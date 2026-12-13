import Foundation

struct PhoneBuild: Equatable {
    let version: String
    let number: Int

    init?(version: String?, build: String?) {
        guard let version, version.range(of: #"\A[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}\z"#, options: .regularExpression) != nil,
              let build, let number = Int(build), (1...999999999).contains(number), String(number) == build
        else { return nil }
        self.version = version
        self.number = number
    }

    static var installed: PhoneBuild? {
        let info = Bundle.main.infoDictionary
        return PhoneBuild(version: info?["CFBundleShortVersionString"] as? String, build: info?["CFBundleVersion"] as? String)
    }

    var label: String { "\(version) (\(number))" }
    func isNewer(than installed: PhoneBuild) -> Bool {
        number > installed.number && version.compare(installed.version, options: .numeric) != .orderedAscending
    }
}
