import Foundation

struct VaultGroup: Codable, Equatable, Identifiable {
    let id, group: String
    let items: [VaultItem]
    func matching(_ term: String) -> [VaultItem] {
        if term.trimmed.isEmpty || group.localizedCaseInsensitiveContains(term.trimmed) { return items }
        return items.filter { item in
            [item.name, item.user ?? "", item.site ?? ""].contains { $0.localizedCaseInsensitiveContains(term.trimmed) }
        }
    }
}

struct VaultItem: Codable, Equatable, Identifiable {
    let id, name: String
    let user, site, note: String?
    let hasSecret: Bool
}

// Deliberately not a persistent draft. Keep credentials out of backups, defaults and retry queues.
struct NewVaultItem: Encodable {
    var name = "", user = "", site = "", secret = "", groupId = ""
}

extension APIClient {
    func revealVault(_ item: VaultItem) async throws -> String {
        struct Value: Decodable { let secret: String? }
        guard item.hasSecret, item.id.wholeMatch(of: #/[A-Za-z0-9_-]+/#) != nil else { throw APIError.invalidConfiguration }
        let result: Value = try await send("/api/vault/items/" + item.id + "/reveal", method: .post)
        guard let value = result.secret, !value.isEmpty else { throw APIError.invalidResponse }
        return value
    }
}
