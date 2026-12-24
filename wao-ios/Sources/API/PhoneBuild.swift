import Foundation

struct PhoneBuild: Equatable {
    static let commitInfoKey = "WAOBuildCommit"
    static let dateInfoKey = "WAOBuildDate"

    let version: String
    let number: Int
    let commit: String?
    let buildDate: String?

    init?(version: String?, build: String?, commit: String? = nil, buildDate: String? = nil) {
        guard let version, version.range(of: #"\A[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}\z"#, options: .regularExpression) != nil,
              let build, let number = Int(build), (1...999999999).contains(number), String(number) == build
        else { return nil }
        self.version = version
        self.number = number
        self.commit = Self.normalizedCommit(commit)
        self.buildDate = Self.normalizedBuildDate(buildDate)
    }

    init?(infoDictionary: [String: Any]?) {
        self.init(
            version: infoDictionary?["CFBundleShortVersionString"] as? String,
            build: infoDictionary?["CFBundleVersion"] as? String,
            commit: infoDictionary?[Self.commitInfoKey] as? String,
            buildDate: infoDictionary?[Self.dateInfoKey] as? String
        )
    }

    static func normalizedCommit(_ raw: String?) -> String? {
        guard let raw else { return nil }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              !(trimmed.hasPrefix("$(") && trimmed.hasSuffix(")")),
              trimmed.range(of: #"\A[0-9A-Fa-f]{7,40}\z"#, options: .regularExpression) != nil
        else { return nil }
        return String(trimmed.lowercased().prefix(8))
    }

    static func normalizedBuildDate(_ raw: String?) -> String? {
        guard let raw else { return nil }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              !(trimmed.hasPrefix("$(") && trimmed.hasSuffix(")"))
        else { return nil }
        return trimmed
    }

    static func normalizedDisplayBuildNumber(_ raw: String?) -> String? {
        guard let raw else { return nil }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let n = Int(trimmed), (1...999999999).contains(n), String(n) == trimmed else { return nil }
        return trimmed
    }

    static func formatLabel(version: String?, build: String?, commit: String? = nil) -> String? {
        guard let version else { return nil }
        let trimmedVersion = version.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedVersion.isEmpty,
              !(trimmedVersion.hasPrefix("$(") && trimmedVersion.hasSuffix(")"))
        else { return nil }
        let parts = [normalizedDisplayBuildNumber(build), normalizedCommit(commit)].compactMap { $0 }
        guard !parts.isEmpty else { return trimmedVersion }
        return "\(trimmedVersion) (\(parts.joined(separator: " · ")))"
    }

    static func formatCopyableSummary(version: String?, build: String?, commit: String? = nil, buildDate: String? = nil) -> String? {
        guard let label = formatLabel(version: version, build: build, commit: commit) else { return nil }
        if let date = normalizedBuildDate(buildDate) {
            return "WAO \(label) · \(date)"
        }
        return "WAO \(label)"
    }

    static func installedLabel(infoDictionary: [String: Any]? = Bundle.main.infoDictionary) -> String {
        formatLabel(
            version: infoDictionary?["CFBundleShortVersionString"] as? String,
            build: infoDictionary?["CFBundleVersion"] as? String,
            commit: infoDictionary?[commitInfoKey] as? String
        ) ?? "未知"
    }

    static func installedBuildDate(infoDictionary: [String: Any]? = Bundle.main.infoDictionary) -> String? {
        normalizedBuildDate(infoDictionary?[dateInfoKey] as? String)
    }

    static func installedCopyableSummary(infoDictionary: [String: Any]? = Bundle.main.infoDictionary) -> String {
        formatCopyableSummary(
            version: infoDictionary?["CFBundleShortVersionString"] as? String,
            build: infoDictionary?["CFBundleVersion"] as? String,
            commit: infoDictionary?[commitInfoKey] as? String,
            buildDate: infoDictionary?[dateInfoKey] as? String
        ) ?? installedLabel(infoDictionary: infoDictionary)
    }

    static var installed: PhoneBuild? {
        PhoneBuild(infoDictionary: Bundle.main.infoDictionary)
    }

    var label: String {
        Self.formatLabel(version: version, build: String(number), commit: commit) ?? "\(version) (\(number))"
    }

    var copyableSummary: String {
        Self.formatCopyableSummary(version: version, build: String(number), commit: commit, buildDate: buildDate) ?? label
    }

    func isNewer(than installed: PhoneBuild) -> Bool {
        number > installed.number && version.compare(installed.version, options: .numeric) != .orderedAscending
    }
}
