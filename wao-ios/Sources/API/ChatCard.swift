import Foundation

struct ChatCard {
    enum Kind: String { case task = "待办", sub = "子任务", document = "文档", note = "小记", event = "日历", drawing = "草图" }
    enum Source {
        case snapshot(Attachment)
        case task(String, sub: String?)
        case document(String)
        case share(String)
        case link
    }
    let kind: Kind
    let source: Source
    let url: URL?
    let title: String
    let excerpt: String

    // Match the standalone forms from the Mac composer. Do not interpret arbitrary
    // HTML or forward a received URL to the authenticated API client.
    init?(body: String, rich: String?, files: [Attachment]) {
        if let file = files.first {
            let lines = body.components(separatedBy: "\n")
            guard files.count == 1, file.idx == 0, rich?.isEmpty != false,
                  let match = file.fileName.wholeMatch(of: #/wao-(note|task|document)-v1-[a-zA-Z0-9_-]{1,128}\.txt/#),
                  lines.count == 2, !lines[1].isEmpty else { return nil }
            kind = match.1 == "note" ? .note : match.1 == "task" ? .task : .document
            let prefix = "[" + (kind == .task ? "任务" : kind.rawValue) + "] "
            guard lines[0].hasPrefix(prefix), lines[0].count > prefix.count else { return nil }
            source = .snapshot(file)
            url = nil
            title = String(lines[0].dropFirst(prefix.count))
            excerpt = lines[1]
            return
        }

        guard body.contains("wao.wayuwa.cn") || rich?.contains("wao.wayuwa.cn") == true else { return nil }
        var href = body.trimmed
        var label = ""
        if var html = rich?.trimmed, !html.isEmpty {
            if html.hasPrefix("<p>"), html.hasSuffix("</p>") { html = String(html.dropFirst(3).dropLast(4)).trimmed }
            if let anchor = html.wholeMatch(of: #/<a (?:[^<>]*\s)?href="([^"<>]+)"[^<>]*>([^<>]*)<\/a>/#) {
                href = String(anchor.1)
                label = String(anchor.2).trimmed.replacingOccurrences(of: "&amp;", with: "&")
            } else if !html.contains("<") { href = html.trimmed }
            else { return nil }
            href = href.replacingOccurrences(of: "&amp;", with: "&")
        } else if let markdown = href.wholeMatch(of: #/\[([^\n]+)\]\(<(https:\/\/[^>]+)>\)/#) {
            label = String(markdown.1)
            href = String(markdown.2)
        }
        if label.lowercased().hasPrefix("http://") || label.lowercased().hasPrefix("https://") {
            guard label == href else { return nil }
            label = ""
        }
        guard !href.contains(where: { $0.isWhitespace || "<>\"'，。！？；、【】《》".contains($0) }),
              !".,!?:;".contains(href.last ?? " "),
              let parts = URLComponents(string: href), parts.scheme == "https", parts.host == "wao.wayuwa.cn",
              parts.user == nil, parts.password == nil, parts.port == nil, let target = parts.url else { return nil }
        func valid(_ value: String?) -> String? {
            guard let value, value.wholeMatch(of: #/[a-zA-Z0-9_-]{1,160}/#) != nil else { return nil }
            return value
        }
        func param(_ name: String) -> String? { parts.queryItems?.first { $0.name == name }?.value }
        url = target
        var summary = ""
        let path = parts.percentEncodedPath
        if path == "/todo", let id = valid(param("task")) {
            let sub = valid(param("sub"))
            guard param("sub") == nil || sub != nil else { return nil }
            kind = sub == nil ? .task : .sub
            source = .task("/api/tasks/" + id, sub: sub)
        } else if let match = path.wholeMatch(of: #/\/s\/t\/([a-zA-Z0-9_-]+)(?:\/([a-zA-Z0-9_-]+))?\/?/#),
                  let id = valid(String(match.1)) {
            kind = match.2 == nil ? .task : .sub
            let sub = match.2.map { "/subs/" + $0 } ?? ""
            source = .task("/api/share/tasks/" + id + sub + (param("openOnly") == "true" ? "?openOnly=true" : ""), sub: nil)
        } else if let match = path.wholeMatch(of: #/\/api\/share\/tasks\/([a-zA-Z0-9_-]+)(\/subs\/[a-zA-Z0-9_-]+)?(?:\.md)?/#) {
            kind = match.2 == nil ? .task : .sub
            let suffix = param("openOnly") == "true" ? "?openOnly=true" : ""
            source = .task("/api/share/tasks/" + match.1 + (match.2 ?? "") + suffix, sub: nil)
        } else if path == "/notes", let id = valid(param("note")) {
            kind = .note
            source = .document(id)
        } else if path.wholeMatch(of: #/\/kb\/[^\/]+/#) != nil, let id = valid(param("doc")) {
            kind = .document
            source = .document(id)
        } else if let match = path.wholeMatch(of: #/\/(?:s\/n|api\/share\/notes)\/([a-zA-Z0-9_-]+)(?:\.md|\/)?/#) {
            kind = .document
            source = .share(String(match.1))
        } else if (path == "/drawings" && valid(param("drawing")) != nil) ||
                    (path == "/s/drawing" && valid(parts.fragment) != nil) {
            kind = .drawing
            source = .link
        } else if path == "/calendar", let date = param("date"), date.wholeMatch(of: #/\d{4}-\d{2}-\d{2}/#) != nil,
                  valid(param("importantDateId") ?? param("holidayCode")) != nil {
            kind = .event
            source = .link
            summary = date
        } else { return nil }
        title = label.isEmpty ? "分享的" + kind.rawValue : label
        excerpt = summary
    }

    struct Details {
        let title, text: String
        var status: String?
        var due: String?
        var note = false
    }

    func load(_ api: APIClient, room: String) async throws -> Details {
        switch source {
        case .snapshot(let file):
            let data = try await api.file(room, attachment: file)
            guard let content = String(data: data, encoding: .utf8) else { throw APIError.invalidResponse }
            let trimmedTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
            let bodyText: String
            if !trimmedTitle.isEmpty, content.hasPrefix(trimmedTitle + "\n\n") {
                bodyText = String(content.dropFirst(trimmedTitle.count + 2))
            } else if !trimmedTitle.isEmpty, content.hasPrefix(trimmedTitle + "\r\n\r\n") {
                bodyText = String(content.dropFirst(trimmedTitle.count + 4))
            } else {
                bodyText = content
            }
            return Details(title: title, text: bodyText)
        case .document(let id):
            let note: Note = try await api.get("/api/docs/" + id)
            return Details(title: note.heading, text: note.renderedBody.summary)
        case .share(let token):
            struct Share: Decodable {
                struct Doc: Decodable { let title, md: String?; let note: Bool? }
                let doc: Doc
            }
            let share: Share = try await api.get("/api/share/notes/" + token)
            return Details(title: share.doc.title ?? title, text: share.doc.md ?? "", note: share.doc.note == true)
        case .task(let path, let sub):
            struct TaskInfo: Decodable {
                struct Step: Decodable { let id, text, desc, status, due: String?; let done: Bool? }
                let title, status, desc, due: String?
                let subs: [Step]?
            }
            let task: TaskInfo = try await api.get(path)
            if let sub {
                guard let step = task.subs?.first(where: { $0.id == sub }) else { throw APIError.invalidResponse }
                return Details(title: step.text ?? title, text: step.desc ?? "",
                               status: step.done == true ? "已完成" : step.status ?? "未完成", due: step.due)
            }
            return Details(title: task.title ?? title, text: task.desc ?? "", status: task.status, due: task.due)
        case .link: return Details(title: title, text: excerpt)
        }
    }
}
