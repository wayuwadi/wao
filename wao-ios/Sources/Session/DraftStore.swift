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

    var mediaCacheDirectory: URL { directory.appending(path: "media-cache") }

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
    private static var writeOptions: Data.WritingOptions {
        #if os(iOS)
        return [.atomic, .completeFileProtection]
        #else
        return [.atomic]
        #endif
    }
    private func write<T: Encodable>(_ value: T, key: String) throws {
        try prepareDirectory()
        let data = try JSONEncoder().encode(value)
        try data.write(to: file(key), options: Self.writeOptions)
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

    func quickReactionState() -> QuickReactionState? {
        guard let data = try? Data(contentsOf: file("quick-reactions-v2")) else { return nil }
        return try? JSONDecoder().decode(QuickReactionState.self, from: data)
    }

    func storeQuickReactionState(_ state: QuickReactionState) throws {
        try write(state, key: "quick-reactions-v2")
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
        if !existing.isEmpty {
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
        let bots = cachedBots()
        let keptBots = bots.filter { allowed.contains($0.key) }
        if keptBots.count != bots.count {
            try? storeCachedBots(keptBots)
        }
        let conversions = cachedMessageConversions()
        let keptConversions = conversions.filter { allowed.contains($0.key) }
        if keptConversions.count != conversions.count {
            try? storeCachedMessageConversions(keptConversions)
        }
    }

    private func cachedRoomIDs() -> [String] {
        guard let data = try? Data(contentsOf: file("cache-rooms")) else { return [] }
        return (try? JSONDecoder().decode([String].self, from: data)) ?? []
    }

    func cachedTodos() -> [PhoneTodo]? {
        guard let data = try? Data(contentsOf: file("cache-todos")) else { return nil }
        return try? JSONDecoder().decode([PhoneTodo].self, from: data)
    }

    func storeCachedTodos(_ todos: [PhoneTodo]) throws {
        try write(todos, key: "cache-todos")
    }

    func cachedNotes() -> [Note]? {
        guard let data = try? Data(contentsOf: file("cache-notes")) else { return nil }
        return try? JSONDecoder().decode([Note].self, from: data)
    }

    func storeCachedNotes(_ notes: [Note]) throws {
        try write(notes, key: "cache-notes")
    }

    func cachedAgenda() -> [String: [AgendaItem]] {
        guard let data = try? Data(contentsOf: file("cache-agenda")) else { return [:] }
        return (try? JSONDecoder().decode([String: [AgendaItem]].self, from: data)) ?? [:]
    }

    func storeCachedAgenda(_ map: [String: [AgendaItem]]) throws {
        var trimmed = map
        if trimmed.count > 60 {
            let keepKeys = trimmed.keys.sorted().suffix(60)
            let allowed = Set(keepKeys)
            trimmed = trimmed.filter { allowed.contains($0.key) }
        }
        try write(trimmed, key: "cache-agenda")
    }

    func cachedAgendaFeeds() -> [String: CalendarFeed] {
        guard let data = try? Data(contentsOf: file("cache-agenda-feeds")) else { return [:] }
        return (try? JSONDecoder().decode([String: CalendarFeed].self, from: data)) ?? [:]
    }

    func storeCachedAgendaFeeds(_ map: [String: CalendarFeed]) throws {
        var trimmed = map
        if trimmed.count > 30 {
            let keepKeys = trimmed.keys.sorted().suffix(30)
            let allowed = Set(keepKeys)
            trimmed = trimmed.filter { allowed.contains($0.key) }
        }
        try write(trimmed, key: "cache-agenda-feeds")
    }

    func cachedExternalFeeds() -> [String: [ExternalCalendarFeed]] {
        guard let data = try? Data(contentsOf: file("cache-external-feeds")) else { return [:] }
        return (try? JSONDecoder().decode([String: [ExternalCalendarFeed]].self, from: data)) ?? [:]
    }

    func storeCachedExternalFeeds(_ map: [String: [ExternalCalendarFeed]]) throws {
        var trimmed = map
        if trimmed.count > 16 {
            let keepKeys = trimmed.keys.sorted().suffix(16)
            let allowed = Set(keepKeys)
            trimmed = trimmed.filter { allowed.contains($0.key) }
        }
        try write(trimmed, key: "cache-external-feeds")
    }

    func cachedTimeAnchorsState() -> CalendarTimeAnchorCacheSnapshot? {
        guard let data = try? Data(contentsOf: file("cache-time-anchors-v1")) else { return nil }
        return try? JSONDecoder().decode(CalendarTimeAnchorCacheSnapshot.self, from: data)
    }

    func storeCachedTimeAnchorsState(_ snapshot: CalendarTimeAnchorCacheSnapshot) throws {
        try write(snapshot, key: "cache-time-anchors-v1")
    }

    func cachedCalendarContext() -> CalendarExemptionContext? {
        guard let data = try? Data(contentsOf: file("cache-calendar-context-v1")) else { return nil }
        return try? JSONDecoder().decode(CalendarExemptionContext.self, from: data)
    }

    func storeCachedCalendarContext(_ context: CalendarExemptionContext) throws {
        try write(context, key: "cache-calendar-context-v1")
    }

    func cachedContacts() -> [Member]? {
        guard let data = try? Data(contentsOf: file("cache-contacts")) else { return nil }
        return try? JSONDecoder().decode([Member].self, from: data)
    }

    func storeCachedContacts(_ contacts: [Member]) throws {
        try write(contacts, key: "cache-contacts")
    }

    func cachedBots() -> [String: [ChatBotProfile]] {
        guard let data = try? Data(contentsOf: file("cache-bots")) else { return [:] }
        return (try? JSONDecoder().decode([String: [ChatBotProfile]].self, from: data)) ?? [:]
    }

    func storeCachedBots(_ bots: [String: [ChatBotProfile]]) throws {
        try write(bots, key: "cache-bots")
    }

    func cachedVault() -> [VaultGroup]? {
        guard let data = try? Data(contentsOf: file("cache-vault")) else { return nil }
        return try? JSONDecoder().decode([VaultGroup].self, from: data)
    }

    func storeCachedVault(_ groups: [VaultGroup]) throws {
        try write(groups, key: "cache-vault")
    }

    static let maxLookupHistoryCount = 50

    func cachedLookupHistory() -> [LocalLookupHistoryItem] {
        guard let data = try? Data(contentsOf: file("cache-lookup-history")) else { return [] }
        return (try? JSONDecoder().decode([LocalLookupHistoryItem].self, from: data)) ?? []
    }

    func storeCachedLookupHistory(_ items: [LocalLookupHistoryItem]) throws {
        let capped = Array(items.prefix(Self.maxLookupHistoryCount))
        if capped.isEmpty {
            try remove("cache-lookup-history")
        } else {
            try write(capped, key: "cache-lookup-history")
        }
    }

    func cachedMessageConversions() -> [String: [String: MessageConversion]] {
        guard let data = try? Data(contentsOf: file("cache-message-conversions")) else { return [:] }
        return (try? JSONDecoder().decode([String: [String: MessageConversion]].self, from: data)) ?? [:]
    }

    func storeCachedMessageConversions(_ map: [String: [String: MessageConversion]]) throws {
        try write(map, key: "cache-message-conversions")
    }

    func conversionsMigratedV1() -> Bool {
        FileManager.default.fileExists(atPath: file("cache-conversions-migrated-v1").path)
    }

    func markConversionsMigratedV1() {
        try? write(true, key: "cache-conversions-migrated-v1")
    }

    func pendingSyncOps() -> [PendingSyncOp] {
        guard let data = try? Data(contentsOf: file("cache-sync-ops")) else { return [] }
        return (try? JSONDecoder().decode([PendingSyncOp].self, from: data)) ?? []
    }

    func storePendingSyncOps(_ ops: [PendingSyncOp]) throws {
        if ops.isEmpty { try remove("cache-sync-ops") }
        else { try write(ops, key: "cache-sync-ops") }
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
                        try item.bytes.write(to: url, options: Self.writeOptions)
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

/// Persists only non-sensitive account/member identity so cold launch can open cached workspace immediately.
struct SessionCache {
    private let directory: URL
    private let fileURL: URL

    init(root: URL = .applicationSupportDirectory) {
        directory = root.appending(path: "WAOSession")
        var filename = "profile.json"
        #if DEBUG && (targetEnvironment(simulator) || SWIFT_PACKAGE)
        if ProcessInfo.processInfo.arguments.contains("-fixture") {
            let account = ProcessInfo.processInfo.environment["WAO_FIXTURE_ACCOUNT"] ?? "fixture"
            let hash = SHA256.hash(data: Data(account.utf8)).map { String(format: "%02x", $0) }.joined()
            filename = "fixture-\(hash).json"
        }
        #endif
        fileURL = directory.appending(path: filename)
    }

    func load() -> AuthSession? {
        guard let data = try? Data(contentsOf: fileURL) else { return nil }
        return try? JSONDecoder().decode(AuthSession.self, from: data)
    }

    func store(_ session: AuthSession) throws {
        let fm = FileManager.default
        if !fm.fileExists(atPath: directory.path) {
            try fm.createDirectory(at: directory, withIntermediateDirectories: true)
        }
        var url = directory
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try url.setResourceValues(values)
        let data = try JSONEncoder().encode(session)
        #if os(iOS)
        try data.write(to: fileURL, options: [.atomic, .completeFileProtection])
        #else
        try data.write(to: fileURL, options: [.atomic])
        #endif
    }

    func clear() {
        try? FileManager.default.removeItem(at: fileURL)
    }
}
