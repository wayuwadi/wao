import Foundation
import CryptoKit

// No private text in defaults, filenames or cloud backups. iOS protects files while locked.
struct DraftStore {
    private let directory: URL
    private static func hash(_ value: String) -> String {
        SHA256.hash(data: Data(value.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    init(profile: AuthSession, root: URL = .applicationSupportDirectory) {
        directory = root.appending(path: "WAODrafts")
            .appending(path: Self.hash(profile.accountId + "\0" + profile.member.id))
    }

    private init(directory: URL) { self.directory = directory }

    func outbox(_ room: String) -> DraftStore {
        DraftStore(directory: file("outbox-" + room).appendingPathExtension("pending"))
    }

    func pending() throws -> [ChatDraft] {
        let fm = FileManager.default
        guard fm.fileExists(atPath: directory.path) else { return [] }
        struct Identity: Decodable { let nonce: String }
        return try fm.contentsOfDirectory(at: directory, includingPropertiesForKeys: [.creationDateKey])
            .filter { $0.pathExtension == "chat" }
            .sorted {
                let date: (URL) -> Date = { (try? $0.resourceValues(forKeys: [.creationDateKey]).creationDate) ?? .distantPast }
                return date($0) < date($1)
            }.map { url in
                let key = try JSONDecoder().decode(Identity.self, from: Data(contentsOf: url)).nonce
                return try chat(key)
            }
    }

    func enqueue(_ draft: ChatDraft, in room: String) throws {
        // Link immutable media before publishing the queue entry. A new draft can now
        // prune its own files without copying a 60 MiB upload on the main thread.
        try prepareDirectory()
        let queue = outbox(room)
        try queue.store(draft, in: draft.nonce, source: mediaDirectory(room))
        try discardChat(room)
    }

    private func file(_ key: String) -> URL {
        let ext = key.hasPrefix("note-") ? ".note" : (key.hasPrefix("cache-") ? ".cache" : ".chat")
        return directory.appending(path: Self.hash(key) + ext)
    }
    private func prepareDirectory() throws {
        let fm = FileManager.default
        if !fm.fileExists(atPath: directory.path) {
            try fm.createDirectory(at: directory, withIntermediateDirectories: true)
        }
        var url = directory
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try url.setResourceValues(values)
    }
    private func write<T: Encodable>(_ value: T, key: String) throws {
        try prepareDirectory()
        let data = try JSONEncoder().encode(value)
        try data.write(to: file(key), options: [.atomic, .completeFileProtection])
    }
    private func remove(_ key: String) throws {
        let path = file(key)
        if FileManager.default.fileExists(atPath: path.path) { try FileManager.default.removeItem(at: path) }
    }
    private func mediaDirectory(_ room: String) -> URL {
        file("chat-" + room).appendingPathExtension("media")
    }

    func recentEmojiKeys() -> [String] {
        guard let data = try? Data(contentsOf: file("recent-emoji")) else { return [] }
        return (try? JSONDecoder().decode([String].self, from: data)) ?? []
    }

    func storeRecentEmoji(_ keys: [String]) throws {
        try write(keys, key: "recent-emoji")
    }

    func cachedInbox() -> Inbox? {
        guard let data = try? Data(contentsOf: file("cache-inbox")) else { return nil }
        return try? JSONDecoder().decode(Inbox.self, from: data)
    }

    func storeCachedInbox(_ inbox: Inbox) throws {
        try write(inbox, key: "cache-inbox")
    }

    func cachedTimeline(_ room: String) -> Timeline? {
        guard let data = try? Data(contentsOf: file("cache-room-" + room)) else { return nil }
        return try? JSONDecoder().decode(Timeline.self, from: data)
    }

    func storeCachedTimeline(_ timeline: Timeline, in room: String) throws {
        try write(timeline, key: "cache-room-" + room)
        var rooms = cachedRoomIDs()
        if !rooms.contains(room) {
            rooms.append(room)
            if rooms.count > 40 {
                let evicted = rooms.removeFirst()
                try? remove("cache-room-" + evicted)
            }
            try? write(rooms, key: "cache-rooms")
        }
    }

    func pruneCachedTimelines(keeping allowed: Set<String>) {
        let existing = cachedRoomIDs()
        guard !existing.isEmpty else { return }
        var kept: [String] = []
        var changed = false
        for room in existing {
            if allowed.contains(room) { kept.append(room) }
            else {
                try? remove("cache-room-" + room)
                changed = true
            }
        }
        if changed { try? write(kept, key: "cache-rooms") }
    }

    private func cachedRoomIDs() -> [String] {
        guard let data = try? Data(contentsOf: file("cache-rooms")) else { return [] }
        return (try? JSONDecoder().decode([String].self, from: data)) ?? []
    }

    func edit(_ room: String, seq: Int) throws -> ChatEdit? {
        let path = file("edit-\(room)-\(seq)")
        guard FileManager.default.fileExists(atPath: path.path) else { return nil }
        return try JSONDecoder().decode(ChatEdit.self, from: Data(contentsOf: path))
    }

    func storeEdit(_ edit: ChatEdit?, room: String, seq: Int) throws {
        let key = "edit-\(room)-\(seq)"
        if let edit { try write(edit, key: key) } else { try remove(key) }
    }

    func chat(_ room: String) throws -> ChatDraft {
        let path = file("chat-" + room)
        guard FileManager.default.fileExists(atPath: path.path) else { return ChatDraft() }
        var draft = try JSONDecoder().decode(ChatDraft.self, from: Data(contentsOf: path))
        for index in draft.media.indices where draft.media[index].bytes.isEmpty {
            let url = mediaDirectory(room).appending(path: draft.media[index].id.uuidString)
            draft.media[index].bytes = try Data(contentsOf: url, options: .mappedIfSafe)
        }
        return draft
    }

    // Write each immutable attachment only once. Publish the new manifest before pruning old files.
    func store(_ draft: ChatDraft, in room: String, source: URL? = nil) throws {
        if draft.isEmpty { try discardChat(room); return }
        let fm = FileManager.default
        let folder = mediaDirectory(room)
        var manifest = draft
        if !draft.media.isEmpty {
            try prepareDirectory()
            try fm.createDirectory(at: folder, withIntermediateDirectories: true)
            for (index, item) in draft.media.enumerated() {
                let url = folder.appending(path: item.id.uuidString)
                if !fm.fileExists(atPath: url.path) {
                    if let old = source?.appending(path: item.id.uuidString), fm.fileExists(atPath: old.path) {
                        try fm.linkItem(at: old, to: url)
                    } else {
                        try item.bytes.write(to: url, options: [.atomic, .completeFileProtection])
                    }
                }
                manifest.media[index].bytes = Data()
            }
        }
        try write(manifest, key: "chat-" + room)
        let keep = Set(draft.media.map { $0.id.uuidString })
        for url in (try? fm.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
            where !keep.contains(url.lastPathComponent) {
            try? fm.removeItem(at: url)
        }
    }

    func discardChat(_ room: String) throws {
        try remove("chat-" + room)
        try? FileManager.default.removeItem(at: mediaDirectory(room))
    }
    // A user can leave a conversation and start the next draft before the prior send returns.
    func acknowledge(_ nonce: String, in room: String) throws {
        // Do not decode all the Base64 attachments again on the send acknowledgement.
        struct Identity: Decodable { let nonce: String }
        let path = file("chat-" + room)
        guard FileManager.default.fileExists(atPath: path.path),
              try JSONDecoder().decode(Identity.self, from: Data(contentsOf: path, options: .mappedIfSafe)).nonce == nonce
        else { return }
        try discardChat(room)
    }
    func store(_ draft: NoteDraft) throws {
        try write(draft, key: "note-" + draft.id)
    }
    func discard(_ draft: NoteDraft) throws { try remove("note-" + draft.id) }
    func notes() throws -> [NoteDraft] {
        let fm = FileManager.default
        guard fm.fileExists(atPath: directory.path) else { return [] }
        let paths = try fm.contentsOfDirectory(at: directory, includingPropertiesForKeys: [.contentModificationDateKey])
        return try paths.filter { $0.pathExtension == "note" }.sorted {
            let time: (URL) -> Date = { (try? $0.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast }
            return time($0) > time($1)
        }.compactMap { path in
            let data = try Data(contentsOf: path)
            return try JSONDecoder().decode(NoteDraft.self, from: data)
        }
    }
}

extension DraftStore {
    // Each module keeps its own collection under the existing account/member directory.
    func planning<T: Codable & Identifiable>(_ type: T.Type) throws -> [T] {
        let path = file("planning-" + String(describing: type))
        guard FileManager.default.fileExists(atPath: path.path) else { return [] }
        return try JSONDecoder().decode([T].self, from: Data(contentsOf: path))
    }

    func keep<T: Codable & Identifiable>(_ value: T, discard: Bool = false) throws {
        var drafts = try planning(T.self).filter { $0.id != value.id }
        if !discard { drafts.insert(value, at: 0) }
        let key = "planning-" + String(describing: T.self)
        if drafts.isEmpty { try remove(key) } else { try write(drafts, key: key) }
    }
}
