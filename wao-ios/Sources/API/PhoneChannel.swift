import Foundation

// Only the owner configures a channel. Neither Bonjour peers nor the feed choose installation URLs.
struct PhoneChannel: Equatable {
    let root: URL
    init?(_ address: String) {
        let value = address.trimmingCharacters(in: .whitespacesAndNewlines)
        guard value.range(of: #"\Ahttps://(?:[A-Za-z0-9-]+\.)+[A-Za-z0-9-]+/(?:[A-Za-z0-9_-]+/)*[a-f0-9]{32}/?\z"#,
                          options: .regularExpression) != nil, let url = URL(string: value) else { return nil }
        root = url
    }

    struct Release {
        let build: PhoneBuild
        let size: Int
        let notes: String
        let install: URL
        let page: URL
    }

    private struct Record: Decodable {
        let version, build, bundle, notes: String
        let size, expires: Int
    }

    func parse(_ data: Data, bundle: String, now: Date = Date()) throws -> Release {
        let item = try JSONDecoder().decode(Record.self, from: data)
        guard item.bundle == bundle, let build = PhoneBuild(version: item.version, build: item.build),
              item.size > 0, item.notes.count <= 500 else { throw APIError.invalidResponse }
        guard Double(item.expires) > now.timeIntervalSince1970 else {
            throw APIError.server("更新包签名已过期，请联系发布者重新签名。")
        }
        let directory = root.appendingPathComponent(item.build)
        var link = URLComponents()
        link.scheme = "itms-services"
        link.host = ""
        link.queryItems = [
            URLQueryItem(name: "action", value: "download-manifest"),
            URLQueryItem(name: "url", value: directory.appendingPathComponent("manifest.plist").absoluteString)
        ]
        guard let install = link.url else { throw APIError.invalidResponse }
        return Release(build: build, size: item.size, notes: item.notes, install: install,
                       page: directory.appendingPathComponent("index.html"))
    }

    func latest(bundle: String, configuration: URLSessionConfiguration = .ephemeral) async throws -> Release {
        configuration.httpCookieStorage = nil
        configuration.urlCredentialStorage = nil
        configuration.urlCache = nil
        configuration.timeoutIntervalForResource = 12
        configuration.allowsCellularAccess = true
        let session = URLSession(configuration: configuration, delegate: NoRedirect(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        let endpoint = root.appendingPathComponent("latest.json")
        let (bytes, response) = try await session.bytes(from: endpoint)
        guard let http = response as? HTTPURLResponse, http.statusCode == 200, http.url == endpoint,
              http.expectedContentLength <= 8192 else { throw APIError.invalidResponse }
        var data = Data()
        for try await byte in bytes {
            guard data.count < 8192 else { throw APIError.invalidResponse }
            data.append(byte)
        }
        return try parse(data, bundle: bundle)
    }
}
