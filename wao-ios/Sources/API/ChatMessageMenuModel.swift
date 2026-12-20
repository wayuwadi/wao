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
    case edit
    case recall

    var id: String { rawValue }
}

struct ChatMessageMenuItem: Equatable, Identifiable {
    let kind: ChatMessageActionKind
    let title: String
    let systemImage: String
    let isDestructive: Bool
    let isDisabled: Bool
    let copyKind: ChatMessageCopyKind?

    var id: ChatMessageActionKind { kind }

    init(
        kind: ChatMessageActionKind,
        title: String,
        systemImage: String,
        isDestructive: Bool = false,
        isDisabled: Bool = false,
        copyKind: ChatMessageCopyKind? = nil
    ) {
        self.kind = kind
        self.title = title
        self.systemImage = systemImage
        self.isDestructive = isDestructive
        self.isDisabled = isDisabled
        self.copyKind = copyKind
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

    static func items(
        for message: Message,
        mine: Bool,
        files: [Attachment],
        hasOwnTodo: Bool,
        hasOwnNote: Bool,
        selecting: Bool
    ) -> [ChatMessageMenuItem] {
        guard !selecting, !message.recalled, message.seq > 0 else { return [] }
        var result: [ChatMessageMenuItem] = []

        if let copy = copyKind(for: message, files: files) {
            result.append(ChatMessageMenuItem(
                kind: .copy,
                title: copy.title,
                systemImage: copy.systemImage,
                copyKind: copy
            ))
        }

        result.append(ChatMessageMenuItem(
            kind: .reply,
            title: "回复",
            systemImage: "arrowshape.turn.up.left"
        ))
        result.append(ChatMessageMenuItem(
            kind: .topic,
            title: "开启话题",
            systemImage: "number.circle"
        ))
        result.append(ChatMessageMenuItem(
            kind: .orca,
            title: "转到 Orca",
            systemImage: "terminal"
        ))
        result.append(ChatMessageMenuItem(
            kind: .select,
            title: "多选",
            systemImage: "checkmark.circle"
        ))
        result.append(ChatMessageMenuItem(
            kind: .collect,
            title: hasOwnTodo ? "已转待办" : "转任务",
            systemImage: hasOwnTodo ? "checkmark.circle.fill" : "checkmark.square",
            isDisabled: hasOwnTodo
        ))

        if !message.body.trimmed.isEmpty || !files.isEmpty {
            result.append(ChatMessageMenuItem(
                kind: .note,
                title: hasOwnNote ? "再次转小记" : "转小记",
                systemImage: "note.text"
            ))
        }

        if mine && message.canEdit {
            result.append(ChatMessageMenuItem(
                kind: .edit,
                title: "编辑消息",
                systemImage: "pencil"
            ))
        }

        if mine {
            result.append(ChatMessageMenuItem(
                kind: .recall,
                title: "撤回消息",
                systemImage: "arrow.uturn.backward",
                isDestructive: true
            ))
        }

        return result
    }
}
