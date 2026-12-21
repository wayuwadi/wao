import Foundation

enum ChatMessageCopyKind: Equatable {
    case text
    case image
    case fileName

    var title: String {
        switch self {
        case .text: return "复制文字"
        case .image: return "复制图片"
        case .fileName: return "复制文件名"
        }
    }

    var shortTitle: String {
        switch self {
        case .text: return "复制"
        case .image: return "复制图片"
        case .fileName: return "复制文件名"
        }
    }

    var systemImage: String {
        switch self {
        case .text: return "doc.on.doc"
        case .image: return "photo.on.rectangle"
        case .fileName: return "doc.on.doc"
        }
    }
}

enum ChatMessageActionKind: String, Equatable, Identifiable {
    case copy
    case reply
    case topic
    case orca
    case select
    case collect
    case note
    case copyLink
    case edit
    case recall

    var id: String { rawValue }
}

struct ChatMessageMenuItem: Equatable, Identifiable {
    let kind: ChatMessageActionKind
    let title: String
    let shortTitle: String
    let systemImage: String
    let isDestructive: Bool
    let isDisabled: Bool
    let copyKind: ChatMessageCopyKind?

    var id: ChatMessageActionKind { kind }

    init(
        kind: ChatMessageActionKind,
        title: String,
        shortTitle: String? = nil,
        systemImage: String,
        isDestructive: Bool = false,
        isDisabled: Bool = false,
        copyKind: ChatMessageCopyKind? = nil
    ) {
        self.kind = kind
        self.title = title
        self.shortTitle = shortTitle ?? title
        self.systemImage = systemImage
        self.isDestructive = isDestructive
        self.isDisabled = isDisabled
        self.copyKind = copyKind
    }
}

struct ChatMessageMenuSection: Equatable, Identifiable {
    let id: String
    let items: [ChatMessageMenuItem]
}

struct ChatMessageMenuLayout: Equatable {
    let quickCards: [ChatMessageMenuItem]
    let sections: [ChatMessageMenuSection]

    var isEmpty: Bool {
        quickCards.isEmpty && sections.isEmpty
    }

    var allItems: [ChatMessageMenuItem] {
        quickCards + sections.flatMap(\.items)
    }
}

enum ChatMessageMenuModel {
    static func copyKind(for message: Message, files: [Attachment]) -> ChatMessageCopyKind? {
        guard !message.recalled else { return nil }
        if !message.body.trimmed.isEmpty {
            return .text
        }
        if files.contains(where: \.isImage) {
            return .image
        }
        if files.contains(where: { !$0.isAudioOrVideo && !$0.fileName.trimmed.isEmpty }) {
            return .fileName
        }
        return nil
    }

    static func messageLinkURL(baseURL: URL, roomId: String, seq: Int) -> String? {
        let cleanRoom = roomId.trimmed
        guard !cleanRoom.isEmpty, seq > 0 else { return nil }
        var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false)
        components?.path = "/communication"
        components?.queryItems = [
            URLQueryItem(name: "room", value: cleanRoom),
            URLQueryItem(name: "message", value: String(seq))
        ]
        return components?.url?.absoluteString
    }

    static func layout(
        for message: Message,
        mine: Bool,
        files: [Attachment],
        hasOwnTodo: Bool,
        hasOwnNote: Bool,
        selecting: Bool
    ) -> ChatMessageMenuLayout {
        guard !selecting, !message.recalled, message.seq > 0 else {
            return ChatMessageMenuLayout(quickCards: [], sections: [])
        }

        let copy = copyKind(for: message, files: files)
        let promotedSelectToCard = (copy == nil)

        // Row 2: 4 equal-width Feishu-style quick cards (all real WAO actions, zero placeholders).
        var quickCards: [ChatMessageMenuItem] = [
            ChatMessageMenuItem(
                kind: .reply,
                title: "回复",
                systemImage: "bubble.left"
            ),
            ChatMessageMenuItem(
                kind: .orca,
                title: "转到 Orca",
                shortTitle: "转到 Orca",
                systemImage: "terminal"
            ),
            ChatMessageMenuItem(
                kind: .topic,
                title: "创建话题",
                systemImage: "text.bubble"
            )
        ]

        if let copy {
            quickCards.append(ChatMessageMenuItem(
                kind: .copy,
                title: copy.title,
                shortTitle: copy.shortTitle,
                systemImage: copy.systemImage,
                copyKind: copy
            ))
        } else {
            quickCards.append(ChatMessageMenuItem(
                kind: .select,
                title: "多选",
                systemImage: "checklist"
            ))
        }

        var sections: [ChatMessageMenuSection] = []

        // Section 1: Standalone high-frequency card (immediately visible in medium detent).
        if !promotedSelectToCard {
            sections.append(ChatMessageMenuSection(
                id: "primary",
                items: [
                    ChatMessageMenuItem(
                        kind: .select,
                        title: "多选",
                        systemImage: "checklist"
                    )
                ]
            ))
        }

        // Section 2: Message management group (peeks in medium detent, full on pull-up).
        var manageItems: [ChatMessageMenuItem] = [
            ChatMessageMenuItem(
                kind: .copyLink,
                title: "复制消息链接",
                systemImage: "link"
            )
        ]
        if mine && message.canEdit {
            manageItems.append(ChatMessageMenuItem(
                kind: .edit,
                title: "编辑消息",
                systemImage: "pencil"
            ))
        }
        if mine {
            manageItems.append(ChatMessageMenuItem(
                kind: .recall,
                title: "撤回消息",
                systemImage: "arrow.uturn.backward",
                isDestructive: true
            ))
        }
        if !manageItems.isEmpty {
            sections.append(ChatMessageMenuSection(id: "manage", items: manageItems))
        }

        // Section 3: WAO productivity extensions group (100% existing WAO features preserved).
        var productivityItems: [ChatMessageMenuItem] = [
            ChatMessageMenuItem(
                kind: .collect,
                title: hasOwnTodo ? "已转待办" : "转待办",
                systemImage: hasOwnTodo ? "checkmark.circle.fill" : "checkmark.square",
                isDisabled: hasOwnTodo
            )
        ]
        if !message.body.trimmed.isEmpty || !files.isEmpty {
            productivityItems.append(ChatMessageMenuItem(
                kind: .note,
                title: hasOwnNote ? "再次转小记" : "转小记",
                systemImage: "note.text"
            ))
        }
        sections.append(ChatMessageMenuSection(id: "productivity", items: productivityItems))

        return ChatMessageMenuLayout(quickCards: quickCards, sections: sections)
    }

    static func items(
        for message: Message,
        mine: Bool,
        files: [Attachment],
        hasOwnTodo: Bool,
        hasOwnNote: Bool,
        selecting: Bool
    ) -> [ChatMessageMenuItem] {
        layout(
            for: message,
            mine: mine,
            files: files,
            hasOwnTodo: hasOwnTodo,
            hasOwnNote: hasOwnNote,
            selecting: selecting
        ).allItems
    }
}
