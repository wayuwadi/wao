import Foundation

enum ChatMessageCopyKind: Equatable {
    case text
    case plainTextStripped
    case markdownSource
    case image
    case fileName

    var title: String {
        switch self {
        case .text: return "复制文字"
        case .plainTextStripped: return "复制纯文本（去符号）"
        case .markdownSource: return "复制 Markdown 原文"
        case .image: return "复制图片"
        case .fileName: return "复制文件名"
        }
    }

    var shortTitle: String {
        switch self {
        case .text: return "复制"
        case .plainTextStripped: return "复制纯文本"
        case .markdownSource: return "复制 Markdown"
        case .image: return "复制图片"
        case .fileName: return "复制文件名"
        }
    }

    var systemImage: String {
        switch self {
        case .text: return "doc.on.doc"
        case .plainTextStripped: return "doc.on.doc"
        case .markdownSource: return "doc.plaintext"
        case .image: return "photo.on.rectangle"
        case .fileName: return "doc.on.doc"
        }
    }
}

enum ChatMessageActionKind: String, Equatable, Identifiable {
    case copy
    case copyMarkdown
    case reply
    case branchReply
    case orca
    case select
    case aiExplain
    case collect
    case note
    case copyLink
    case edit
    case recall
    case delete

    var id: String { rawValue }
}

struct ChatMessageMenuItem: Equatable, Identifiable {
    let kind: ChatMessageActionKind
    let title: String
    let shortTitle: String
    let systemImage: String
    let isDestructive: Bool
    let isDisabled: Bool
    let isActive: Bool
    let copyKind: ChatMessageCopyKind?

    var id: ChatMessageActionKind { kind }

    init(
        kind: ChatMessageActionKind,
        title: String,
        shortTitle: String? = nil,
        systemImage: String,
        isDestructive: Bool = false,
        isDisabled: Bool = false,
        isActive: Bool = false,
        copyKind: ChatMessageCopyKind? = nil
    ) {
        self.kind = kind
        self.title = title
        self.shortTitle = shortTitle ?? title
        self.systemImage = systemImage
        self.isDestructive = isDestructive
        self.isDisabled = isDisabled
        self.isActive = isActive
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
        if message.isDirectCallMessage {
            return .text
        }
        if ChatRichTextMarkdown.supportsDualCopy(for: message) {
            return .plainTextStripped
        }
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
        selecting: Bool,
        allowBranchReply: Bool = true
    ) -> ChatMessageMenuLayout {
        guard !selecting, message.seq > 0 else {
            return ChatMessageMenuLayout(quickCards: [], sections: [])
        }

        let deleteItem = ChatMessageMenuItem(
            kind: .delete,
            title: "删除",
            systemImage: "trash",
            isDestructive: true
        )

        if message.recalled {
            return ChatMessageMenuLayout(
                quickCards: [],
                sections: [ChatMessageMenuSection(id: "manage", items: [deleteItem])]
            )
        }

        let copy = copyKind(for: message, files: files)
        let canConvertToNote = !message.body.trimmed.isEmpty || !files.isEmpty
        let promotedSelectToCard = !canConvertToNote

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
                kind: .collect,
                title: hasOwnTodo ? "取消转待办" : "转待办",
                shortTitle: hasOwnTodo ? "取消转待办" : "转待办",
                systemImage: hasOwnTodo ? "checkmark.square.fill" : "checkmark.square",
                isActive: hasOwnTodo
            )
        ]

        if canConvertToNote {
            quickCards.append(ChatMessageMenuItem(
                kind: .note,
                title: hasOwnNote ? "取消转小记" : "转小记",
                shortTitle: hasOwnNote ? "取消转小记" : "转小记",
                systemImage: hasOwnNote ? "doc.text.fill" : "note.text",
                isActive: hasOwnNote
            ))
        } else {
            quickCards.append(ChatMessageMenuItem(
                kind: .select,
                title: "多选",
                systemImage: "checklist"
            ))
        }

        var sections: [ChatMessageMenuSection] = []

        // Section 1: Branch reply, batch selection & AI explain (immediately visible in medium detent).
        var primaryItems: [ChatMessageMenuItem] = []
        if allowBranchReply {
            primaryItems.append(ChatMessageMenuItem(
                kind: .branchReply,
                title: "分支回复",
                systemImage: "arrow.branch"
            ))
        }
        if !promotedSelectToCard {
            primaryItems.append(ChatMessageMenuItem(
                kind: .select,
                title: "多选",
                systemImage: "checklist"
            ))
        }
        if !message.body.trimmed.isEmpty {
            primaryItems.append(ChatMessageMenuItem(
                kind: .aiExplain,
                title: "AI 解释",
                systemImage: "lightbulb"
            ))
        }
        if !primaryItems.isEmpty {
            sections.append(ChatMessageMenuSection(
                id: "primary",
                items: primaryItems
            ))
        }

        // Section 2: Copy & message management group (peeks in medium detent, full on pull-up).
        var manageItems: [ChatMessageMenuItem] = []
        if let copy {
            if copy == .plainTextStripped {
                manageItems.append(ChatMessageMenuItem(
                    kind: .copy,
                    title: ChatMessageCopyKind.plainTextStripped.title,
                    shortTitle: ChatMessageCopyKind.plainTextStripped.shortTitle,
                    systemImage: ChatMessageCopyKind.plainTextStripped.systemImage,
                    copyKind: .plainTextStripped
                ))
                manageItems.append(ChatMessageMenuItem(
                    kind: .copyMarkdown,
                    title: ChatMessageCopyKind.markdownSource.title,
                    shortTitle: ChatMessageCopyKind.markdownSource.shortTitle,
                    systemImage: ChatMessageCopyKind.markdownSource.systemImage,
                    copyKind: .markdownSource
                ))
            } else {
                manageItems.append(ChatMessageMenuItem(
                    kind: .copy,
                    title: copy.title,
                    shortTitle: copy.shortTitle,
                    systemImage: copy.systemImage,
                    copyKind: copy
                ))
            }
        }
        manageItems.append(ChatMessageMenuItem(
            kind: .copyLink,
            title: "复制消息链接",
            systemImage: "link"
        ))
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
        manageItems.append(deleteItem)
        if !manageItems.isEmpty {
            sections.append(ChatMessageMenuSection(id: "manage", items: manageItems))
        }

        return ChatMessageMenuLayout(quickCards: quickCards, sections: sections)
    }

    static func items(
        for message: Message,
        mine: Bool,
        files: [Attachment],
        hasOwnTodo: Bool,
        hasOwnNote: Bool,
        selecting: Bool,
        allowBranchReply: Bool = true
    ) -> [ChatMessageMenuItem] {
        layout(
            for: message,
            mine: mine,
            files: files,
            hasOwnTodo: hasOwnTodo,
            hasOwnNote: hasOwnNote,
            selecting: selecting,
            allowBranchReply: allowBranchReply
        ).allItems
    }
}
