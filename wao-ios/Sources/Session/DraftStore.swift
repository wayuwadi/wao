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

    private func file(_ key: String) -> URL { directory.appending(path: Self.hash(key) + (key.hasPrefix("note-") ? ".note" : ".chat")) }
    private func write<T: Encodable>(_ value: T, key: String) throws {
        let fm = FileManager.default
        if !fm.fileExists(atPath: directory.path) {
            try fm.createDirectory(at: directory, withIntermediateDirectories: true)
        }
        var url = directory
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try url.setResourceValues(values)
        let data = try JSONEncoder().encode(value)
        try data.write(to: file(key), options: [.atomic, .completeFileProtection])
    }
    private func remove(_ key: String) throws {
        let path = file(key)
        if FileManager.default.fileExists(atPath: path.path) { try FileManager.default.removeItem(at: path) }
    }
    func chat(_ room: String) throws -> ChatDraft {
        let path = file("chat-" + room)
        guard FileManager.default.fileExists(atPath: path.path) else { return ChatDraft() }
        return try JSONDecoder().decode(ChatDraft.self, from: Data(contentsOf: path))
    }
    func store(_ draft: ChatDraft, in room: String) throws {
        if draft.isEmpty { try remove("chat-" + room) }
        else { try write(draft, key: "chat-" + room) }
    }
    // A user can leave a conversation and start the next draft before the prior send returns.
    func acknowledge(_ nonce: String, in room: String) throws {
        // Do not decode all the Base64 attachments again on the send acknowledgement.
        struct Identity: Decodable { let nonce: String }
        let path = file("chat-" + room)
        guard FileManager.default.fileExists(atPath: path.path),
              try JSONDecoder().decode(Identity.self, from: Data(contentsOf: path, options: .mappedIfSafe)).nonce == nonce
        else { return }
        try remove("chat-" + room)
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
