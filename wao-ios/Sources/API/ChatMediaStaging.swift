import Foundation

// MARK: - Preview & Staging Models

enum ChatImagePreviewSource: Equatable, Sendable {
    case picker(pendingVideos: [DraftMedia])
    case camera
    case draft
}

struct DraftPhotoOrigin: Equatable, Sendable {
    let rawBytes: Data
    let editState: ChatImageEditState
    let hasRawSource: Bool

    init(rawBytes: Data, editState: ChatImageEditState, hasRawSource: Bool = true) {
        self.rawBytes = rawBytes
        self.editState = editState
        self.hasRawSource = hasRawSource
    }
}

struct ChatPhotoQueueItem: Identifiable, Equatable, Sendable {
    let id: UUID
    let rawBytes: Data
    var draftMediaID: UUID?
    var editState: ChatImageEditState
    var isSelected: Bool
    var revision: Int
    var estimatedOriginalBytes: Int?
    var useOriginal: Bool
    var hasRawOrigin: Bool

    init(
        id: UUID = UUID(),
        rawBytes: Data,
        draftMediaID: UUID? = nil,
        editState: ChatImageEditState = .identity,
        isSelected: Bool = true,
        revision: Int = 0,
        estimatedOriginalBytes: Int? = nil,
        useOriginal: Bool = false,
        hasRawOrigin: Bool = true
    ) {
        self.id = id
        self.rawBytes = rawBytes
        self.draftMediaID = draftMediaID
        self.editState = editState
        self.isSelected = isSelected
        self.revision = revision
        self.estimatedOriginalBytes = estimatedOriginalBytes
        self.useOriginal = useOriginal
        self.hasRawOrigin = hasRawOrigin
    }

    var isEdited: Bool { !editState.isIdentity }

    var cacheKey: String { "\(id.uuidString)-\(revision)" }

    var displayOriginalBytes: Int {
        if let estimatedOriginalBytes { return estimatedOriginalBytes }
        if !isEdited { return rawBytes.count }
        let area = Double(editState.cropRect.width * editState.cropRect.height)
        return max(1024, Int(Double(rawBytes.count) * max(area, 0.1)))
    }
}

struct ChatImagePreviewSession: Identifiable, Equatable, Sendable {
    let id: UUID
    let source: ChatImagePreviewSource
    let items: [ChatPhotoQueueItem]
    let initialIndex: Int
    let initialUseOriginal: Bool

    init(
        id: UUID = UUID(),
        source: ChatImagePreviewSource,
        items: [ChatPhotoQueueItem],
        initialIndex: Int,
        initialUseOriginal: Bool
    ) {
        self.id = id
        self.source = source
        self.items = items
        self.initialIndex = initialIndex
        self.initialUseOriginal = initialUseOriginal
    }
}

enum ChatImagePreviewOutcome: Equatable, Sendable {
    case confirm(items: [ChatPhotoQueueItem], useOriginal: Bool, hasChanges: Bool)
    case dismiss(items: [ChatPhotoQueueItem], useOriginal: Bool, hasChanges: Bool)
}

struct PreparedMediaUpdate: Equatable, Sendable {
    let newMedia: [DraftMedia]
    let updatedOrigins: [UUID: DraftPhotoOrigin]
}

// MARK: - Composer Image Staging Pipeline

enum ChatMediaStaging {
    static let maxMediaCount = 9

    static func remainingCapacity(for draft: ChatDraft) -> Int {
        max(0, maxMediaCount - draft.media.count)
    }

    static func defaultUseOriginal(for draft: ChatDraft) -> Bool {
        let images = draft.media.filter { $0.video == nil }
        return !images.isEmpty && images.allSatisfy { $0.isOriginal == true }
    }

    static func confirmButtonTitle(for source: ChatImagePreviewSource, selectedCount: Int) -> String {
        switch source {
        case .draft:
            return selectedCount > 0 ? "完成 (\(selectedCount))" : "完成"
        case .picker, .camera:
            return selectedCount > 0 ? "添加 (\(selectedCount))" : "添加"
        }
    }

    static func confirmButtonAccessibilityLabel(for source: ChatImagePreviewSource, selectedCount: Int) -> String {
        switch source {
        case .draft:
            return selectedCount > 0 ? "完成，保留 \(selectedCount) 张图片" : "完成，移除全部图片"
        case .picker, .camera:
            return selectedCount > 0 ? "添加 \(selectedCount) 张图片" : "添加图片"
        }
    }

    static func canConfirm(for source: ChatImagePreviewSource, selectedCount: Int) -> Bool {
        switch source {
        case .draft:
            return true
        case .picker, .camera:
            return selectedCount > 0
        }
    }

    static func makeDraftPreviewSession(
        draft: ChatDraft,
        opening item: DraftMedia,
        origins: [UUID: DraftPhotoOrigin]
    ) -> ChatImagePreviewSession? {
        let draftImages = draft.media.filter { $0.video == nil }
        guard let initialIndex = draftImages.firstIndex(where: { $0.id == item.id }) else { return nil }
        let queueItems: [ChatPhotoQueueItem] = draftImages.map { media in
            if let origin = origins[media.id] {
                return ChatPhotoQueueItem(
                    rawBytes: origin.rawBytes,
                    draftMediaID: media.id,
                    editState: origin.editState,
                    isSelected: true,
                    useOriginal: media.isOriginal == true,
                    hasRawOrigin: origin.hasRawSource
                )
            }
            return ChatPhotoQueueItem(
                rawBytes: media.bytes,
                draftMediaID: media.id,
                editState: .identity,
                isSelected: true,
                useOriginal: media.isOriginal == true,
                hasRawOrigin: media.isOriginal == true && media.isEdited != true
            )
        }
        return ChatImagePreviewSession(
            source: .draft,
            items: queueItems,
            initialIndex: initialIndex,
            initialUseOriginal: defaultUseOriginal(for: draft)
        )
    }

    static func makeIncomingPreviewSession(
        source: ChatImagePreviewSource,
        rawPhotos: [Data],
        existingDraft: ChatDraft
    ) throws -> ChatImagePreviewSession {
        guard existingDraft.voice == nil else {
            throw APIError.server("请先移除语音")
        }
        let extraVideosCount: Int
        if case .picker(let pendingVideos) = source {
            extraVideosCount = pendingVideos.count
        } else {
            extraVideosCount = 0
        }
        guard existingDraft.media.count + extraVideosCount + rawPhotos.count <= maxMediaCount else {
            throw APIError.server("每条消息最多添加 9 个图片或视频")
        }
        let initialOriginal = defaultUseOriginal(for: existingDraft)
        let queueItems = rawPhotos.map { raw in
            ChatPhotoQueueItem(
                rawBytes: raw,
                useOriginal: initialOriginal,
                hasRawOrigin: true
            )
        }
        return ChatImagePreviewSession(
            source: source,
            items: queueItems,
            initialIndex: 0,
            initialUseOriginal: initialOriginal
        )
    }

    static func exportQueueItems(
        _ items: [ChatPhotoQueueItem],
        existingByID: [UUID: DraftMedia] = [:],
        existingOrigins: [UUID: DraftPhotoOrigin] = [:]
    ) throws -> [(oldID: UUID?, media: DraftMedia, origin: DraftPhotoOrigin)] {
        var outputs: [(oldID: UUID?, media: DraftMedia, origin: DraftPhotoOrigin)] = []
        outputs.reserveCapacity(items.count)
        for item in items {
            try Task.checkCancellation()
            if let existingID = item.draftMediaID,
               let existing = existingByID[existingID],
               (existing.isOriginal == true) == item.useOriginal {
                let editUnchanged: Bool
                if let prevOrigin = existingOrigins[existingID] {
                    editUnchanged = prevOrigin.editState == item.editState
                } else {
                    editUnchanged = !item.isEdited
                }
                if editUnchanged {
                    let origin = DraftPhotoOrigin(
                        rawBytes: item.rawBytes,
                        editState: item.editState,
                        hasRawSource: item.hasRawOrigin
                    )
                    outputs.append((existingID, existing, origin))
                    continue
                }
            }

            let mode: ChatImageExportMode = item.useOriginal ? .original : .standard
            let result = try ChatImageProcessor.prepareForSend(
                sourceData: item.rawBytes,
                edits: item.isEdited ? item.editState : nil,
                options: ChatImageExportOptions(mode: mode)
            )
            let wasEdited = item.isEdited || (!item.hasRawOrigin && (item.draftMediaID.flatMap { existingByID[$0]?.isEdited } == true))
            let media = DraftMedia(
                result.data,
                isOriginal: result.isOriginal ? true : nil,
                isEdited: wasEdited ? true : nil
            )
            let origin = DraftPhotoOrigin(
                rawBytes: item.rawBytes,
                editState: item.editState,
                hasRawSource: item.hasRawOrigin
            )
            outputs.append((item.draftMediaID, media, origin))
        }
        return outputs
    }

    static func prepareOutcome(
        _ outcome: ChatImagePreviewOutcome,
        session: ChatImagePreviewSession,
        currentDraft: ChatDraft,
        currentOrigins: [UUID: DraftPhotoOrigin]
    ) throws -> PreparedMediaUpdate? {
        switch outcome {
        case .dismiss(let items, _, let hasChanges):
            guard session.source == .draft, hasChanges else { return nil }
            return try buildDraftReplacement(
                selectedItems: items.filter(\.isSelected),
                currentDraft: currentDraft,
                currentOrigins: currentOrigins
            )

        case .confirm(let items, _, let hasChanges):
            let selected = items.filter(\.isSelected)
            switch session.source {
            case .draft:
                guard hasChanges else { return nil }
                return try buildDraftReplacement(
                    selectedItems: selected,
                    currentDraft: currentDraft,
                    currentOrigins: currentOrigins
                )
            case .camera:
                guard !selected.isEmpty else { return nil }
                return try buildIncomingAddition(
                    selectedItems: selected,
                    pendingVideos: [],
                    currentDraft: currentDraft,
                    currentOrigins: currentOrigins
                )
            case .picker(let pendingVideos):
                guard !selected.isEmpty else { return nil }
                return try buildIncomingAddition(
                    selectedItems: selected,
                    pendingVideos: pendingVideos,
                    currentDraft: currentDraft,
                    currentOrigins: currentOrigins
                )
            }
        }
    }

    static func prepareToggleAllOriginal(
        useOriginal: Bool,
        currentDraft: ChatDraft,
        currentOrigins: [UUID: DraftPhotoOrigin]
    ) throws -> PreparedMediaUpdate? {
        let draftImages = currentDraft.media.filter { $0.video == nil }
        guard !draftImages.isEmpty else { return nil }
        let queueItems: [ChatPhotoQueueItem] = draftImages.map { media in
            if let origin = currentOrigins[media.id] {
                return ChatPhotoQueueItem(
                    rawBytes: origin.rawBytes,
                    draftMediaID: media.id,
                    editState: origin.editState,
                    isSelected: true,
                    useOriginal: useOriginal,
                    hasRawOrigin: origin.hasRawSource
                )
            }
            return ChatPhotoQueueItem(
                rawBytes: media.bytes,
                draftMediaID: media.id,
                editState: .identity,
                isSelected: true,
                useOriginal: useOriginal,
                hasRawOrigin: media.isOriginal == true && media.isEdited != true
            )
        }
        return try buildDraftReplacement(
            selectedItems: queueItems,
            currentDraft: currentDraft,
            currentOrigins: currentOrigins
        )
    }

    static func commit(
        _ update: PreparedMediaUpdate,
        to draft: inout ChatDraft,
        origins: inout [UUID: DraftPhotoOrigin]
    ) {
        draft.media = update.newMedia
        draft.revise()
        origins = update.updatedOrigins
    }

    @discardableResult
    static func applyPreviewOutcome(
        _ outcome: ChatImagePreviewOutcome,
        session: ChatImagePreviewSession,
        to draft: inout ChatDraft,
        origins: inout [UUID: DraftPhotoOrigin]
    ) throws -> Bool {
        guard let update = try prepareOutcome(
            outcome,
            session: session,
            currentDraft: draft,
            currentOrigins: origins
        ) else {
            return false
        }
        commit(update, to: &draft, origins: &origins)
        return true
    }

    @discardableResult
    static func toggleAllOriginal(
        _ useOriginal: Bool,
        in draft: inout ChatDraft,
        origins: inout [UUID: DraftPhotoOrigin]
    ) throws -> Bool {
        guard let update = try prepareToggleAllOriginal(
            useOriginal: useOriginal,
            currentDraft: draft,
            currentOrigins: origins
        ) else {
            return false
        }
        commit(update, to: &draft, origins: &origins)
        return true
    }

    static func removeMedia(
        id: UUID,
        from draft: inout ChatDraft,
        origins: inout [UUID: DraftPhotoOrigin]
    ) {
        draft.media.removeAll { $0.id == id }
        origins.removeValue(forKey: id)
        draft.revise()
    }

    // MARK: - Helpers

    private static func buildDraftReplacement(
        selectedItems: [ChatPhotoQueueItem],
        currentDraft: ChatDraft,
        currentOrigins: [UUID: DraftPhotoOrigin]
    ) throws -> PreparedMediaUpdate {
        let existingByID = Dictionary(uniqueKeysWithValues: currentDraft.media.map { ($0.id, $0) })
        let exported = try exportQueueItems(
            selectedItems,
            existingByID: existingByID,
            existingOrigins: currentOrigins
        )

        var exportedByOldID: [UUID: DraftMedia] = [:]
        var unmatchedNew: [DraftMedia] = []
        for entry in exported {
            if let oldID = entry.oldID, existingByID[oldID] != nil {
                exportedByOldID[oldID] = entry.media
            } else {
                unmatchedNew.append(entry.media)
            }
        }

        var newMedia: [DraftMedia] = []
        newMedia.reserveCapacity(currentDraft.media.count)
        for existing in currentDraft.media {
            if existing.video != nil {
                newMedia.append(existing)
            } else if let replacement = exportedByOldID[existing.id] {
                newMedia.append(replacement)
            }
        }
        newMedia.append(contentsOf: unmatchedNew)

        var candidate = currentDraft
        candidate.media = []
        if !newMedia.isEmpty {
            try candidate.validateMedia(newMedia)
        }

        let keptIDs = Set(newMedia.map(\.id))
        var updatedOrigins = currentOrigins.filter { keptIDs.contains($0.key) }
        for entry in exported where keptIDs.contains(entry.media.id) {
            updatedOrigins[entry.media.id] = entry.origin
        }
        return PreparedMediaUpdate(newMedia: newMedia, updatedOrigins: updatedOrigins)
    }

    private static func buildIncomingAddition(
        selectedItems: [ChatPhotoQueueItem],
        pendingVideos: [DraftMedia],
        currentDraft: ChatDraft,
        currentOrigins: [UUID: DraftPhotoOrigin]
    ) throws -> PreparedMediaUpdate {
        let exported = try exportQueueItems(selectedItems)
        let additions = exported.map(\.media) + pendingVideos
        try currentDraft.validateMedia(additions)
        let newMedia = currentDraft.media + additions
        let keptIDs = Set(newMedia.map(\.id))
        var updatedOrigins = currentOrigins.filter { keptIDs.contains($0.key) }
        for entry in exported {
            updatedOrigins[entry.media.id] = entry.origin
        }
        return PreparedMediaUpdate(newMedia: newMedia, updatedOrigins: updatedOrigins)
    }
}
