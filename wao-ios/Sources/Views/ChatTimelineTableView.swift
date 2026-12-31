import SwiftUI
import UIKit

private let chatRichCellReuseID = "WAOChatRichCell"
private let chatPendingCellReuseID = "WAOChatPendingCell"
private let chatLoadEarlierCellReuseID = "WAOChatLoadEarlierCell"

enum ChatTimelineRowID: Hashable {
    case loadEarlier
    case message(Int)
    case pending(String)
}

struct ChatTimelineRow {
    enum Kind {
        case loadEarlier
        case nativeText(Message, ChatNativeMessageProps)
        case richMessage(Message, [Attachment])
        case pending(OutgoingMessage)
    }

    let id: ChatTimelineRowID
    let cacheRowId: String
    let fingerprint: Int
    let estimatedHeight: Double
    let kind: Kind

    var renderingKind: ChatCellRenderingKind {
        switch kind {
        case .nativeText: return .nativeText
        case .richMessage: return .swiftUIRich
        case .pending: return .pending
        case .loadEarlier: return .loadEarlier
        }
    }
}

struct ChatScrollToBottomCommand: Equatable {
    let token: Int
    let animated: Bool
}

struct ChatJumpToSeqCommand: Equatable {
    let token: Int
    let seq: Int
    let animated: Bool

    init(token: Int, seq: Int, animated: Bool = true) {
        self.token = token
        self.seq = seq
        self.animated = animated
    }
}

/// High-determinism 120Hz UIKit UITableView chat timeline container.
/// - Common text/link/mention/quote/Markdown bubbles render in zero-SwiftUI, zero-AutoLayout
///   `ChatNativeTextMessageCell` with exact cached `heightForRowAt` (< 1ms/cell).
/// - Complex media/card/reaction/conversion rows use isolated reuse IDs with `UIHostingConfiguration`.
/// - `UITableViewDataSourcePrefetching` pre-warms layouts, NSAttributedString, avatars, and thumbnails off-main-thread.
/// - All table mutations are strictly deferred while `isUserDragging || isUserDecelerating`.
/// - Sub-pixel physical `contentOffset` anchoring preserves viewport position on history prepend.
struct ChatTimelineTableView<RowContent: View>: UIViewRepresentable {
    @EnvironmentObject private var space: Workspace
    @EnvironmentObject private var audio: ChatAudio
    @EnvironmentObject private var pictures: ChatPictures
    @Environment(\.sizeCategory) private var sizeCategory

    let roomId: String
    let rows: [ChatTimelineRow]
    let latestMessageSeq: Int?
    let ready: Bool
    let isLoadingEarlier: Bool
    let isJumpingToHistory: Bool
    let dismissKeyboardOnTap: Bool
    let scrollToBottomCommand: ChatScrollToBottomCommand
    let jumpToSeqCommand: ChatJumpToSeqCommand?
    let onViewportStateChanged: (Bool, Int?) -> Void
    let onBackgroundTap: () -> Void
    let nativeCallbacks: (Message) -> ChatNativeMessageCallbacks
    @ViewBuilder let rowContent: (ChatTimelineRow) -> RowContent

    func makeCoordinator() -> Coordinator {
        Coordinator(parent: self)
    }

    func makeUIView(context: Context) -> ChatTableView {
        let tableView = ChatTableView(frame: .zero, style: .plain)
        tableView.backgroundColor = .clear
        tableView.separatorStyle = .none
        tableView.allowsSelection = false
        tableView.keyboardDismissMode = .interactive
        tableView.contentInsetAdjustmentBehavior = .never
        tableView.contentInset = UIEdgeInsets(top: 4, left: 0, bottom: 4, right: 0)
        tableView.scrollIndicatorInsets = UIEdgeInsets(top: 4, left: 0, bottom: 4, right: 0)
        tableView.showsVerticalScrollIndicator = true
        tableView.alwaysBounceVertical = true
        tableView.sectionHeaderTopPadding = 0
        tableView.rowHeight = UITableView.automaticDimension
        // Use .enabled (not .enabledIncludingConstraints) to prevent per-frame Auto Layout cascades.
        tableView.selfSizingInvalidation = .enabled

        tableView.register(ChatNativeTextMessageCell.self, forCellReuseIdentifier: ChatNativeTextMessageCell.reuseID)
        tableView.register(UITableViewCell.self, forCellReuseIdentifier: chatRichCellReuseID)
        tableView.register(UITableViewCell.self, forCellReuseIdentifier: chatPendingCellReuseID)
        tableView.register(UITableViewCell.self, forCellReuseIdentifier: chatLoadEarlierCellReuseID)

        let coordinator = context.coordinator
        coordinator.tableView = tableView
        tableView.dataSource = coordinator
        tableView.delegate = coordinator
        tableView.prefetchDataSource = coordinator
        tableView.onLayoutUpdated = { [weak coordinator] in
            coordinator?.handleTableViewLayoutSubviews()
        }

        let tap = UITapGestureRecognizer(target: coordinator, action: #selector(Coordinator.handleBackgroundTap))
        tap.cancelsTouchesInView = false
        tap.delaysTouchesBegan = false
        tap.delaysTouchesEnded = false
        tap.delegate = coordinator
        tableView.addGestureRecognizer(tap)
        coordinator.backgroundTapGesture = tap

        return tableView
    }

    func updateUIView(_ tableView: ChatTableView, context: Context) {
        let coordinator = context.coordinator
        coordinator.update(with: self, tableView: tableView)
    }

    static func dismantleUIView(_ uiView: ChatTableView, coordinator: Coordinator) {
        coordinator.cancelAllPrefetchTasks()
        uiView.onLayoutUpdated = nil
        uiView.dataSource = nil
        uiView.delegate = nil
        uiView.prefetchDataSource = nil
    }

    // MARK: - Custom UITableView Subclass

    final class ChatTableView: UITableView {
        var onLayoutUpdated: (() -> Void)?

        override func layoutSubviews() {
            super.layoutSubviews()
            onLayoutUpdated?()
        }
    }

    // MARK: - Coordinator

    final class Coordinator: NSObject, UITableViewDataSource, UITableViewDelegate, UITableViewDataSourcePrefetching, UIGestureRecognizerDelegate {
        var parent: ChatTimelineTableView
        weak var tableView: ChatTableView?
        weak var backgroundTapGesture: UITapGestureRecognizer?

        private var rows: [ChatTimelineRow] = []
        private var rowIndexByID: [ChatTimelineRowID: Int] = [:]
        private var anchorState = ChatScrollAnchorStateMachine()

        private var hasCompletedInitialAnchor = false
        private var needsInitialBottomScroll = false
        private var initialAnchorTimestamp: TimeInterval = 0

        private var lastScrollToBottomToken = 0
        private var lastJumpToSeqToken = 0
        private var pendingJumpSeq: Int?

        private var deferredParentUpdate: ChatTimelineTableView?
        private var prefetchLayoutTasks: [ChatTimelineRowID: Task<Void, Never>] = [:]

        private var lastKnownBoundsHeight: CGFloat = 0
        private var lastKnownContentHeight: CGFloat = 0
        private var lastReportedAtEnd: Bool?
        private var lastReportedLatestVisibleSeq: Int?
        private var suppressScrollEvents = false

        init(parent: ChatTimelineTableView) {
            self.parent = parent
            self.lastScrollToBottomToken = parent.scrollToBottomCommand.token
            self.lastJumpToSeqToken = parent.jumpToSeqCommand?.token ?? 0
            super.init()
        }

        private var contentSizeCategoryKey: String {
            String(describing: parent.sizeCategory)
        }

        private var currentTableWidth: Double {
            let width = Double(tableView?.bounds.width ?? 0)
            return width > 0 ? width : 390
        }

        func cancelAllPrefetchTasks() {
            for task in prefetchLayoutTasks.values {
                task.cancel()
            }
            prefetchLayoutTasks.removeAll()
        }

        // MARK: - Diff & Update (Strict Scroll-Interaction Deferral)

        func update(with newParent: ChatTimelineTableView, tableView: ChatTableView) {
            let hasExplicitScrollCommand = newParent.scrollToBottomCommand.token != lastScrollToBottomToken
                || (newParent.jumpToSeqCommand != nil && newParent.jumpToSeqCommand?.token != lastJumpToSeqToken)

            // Strictly defer all O(N) diffing & table mutations while user is dragging or decelerating!
            if anchorState.shouldDeferTableMutation && !hasExplicitScrollCommand {
                deferredParentUpdate = newParent
                return
            }
            deferredParentUpdate = nil
            applyUpdate(newParent, tableView: tableView)
        }

        private func flushDeferredUpdateIfNeeded() {
            guard !anchorState.shouldDeferTableMutation,
                  let pending = deferredParentUpdate,
                  let tableView else { return }
            deferredParentUpdate = nil
            applyUpdate(pending, tableView: tableView)
        }

        private func applyUpdate(_ newParent: ChatTimelineTableView, tableView: ChatTableView) {
            let oldRows = self.rows
            let oldReady = self.parent.ready
            self.parent = newParent

            anchorState.isLoadingEarlier = newParent.isLoadingEarlier
            anchorState.isJumpingToHistory = newParent.isJumpingToHistory

            let newRows = newParent.rows
            let oldIDs = oldRows.map(\.id)
            let newIDs = newRows.map(\.id)

            let oldMessageSeqs = oldRows.compactMap { row -> Int? in
                if case .message(let seq) = row.id { return seq }
                return nil
            }
            let newMessageSeqs = newRows.compactMap { row -> Int? in
                if case .message(let seq) = row.id { return seq }
                return nil
            }

            let becameReady = !oldReady && newParent.ready
            let isInitialPopulate = !hasCompletedInitialAnchor && newParent.ready && !newRows.isEmpty

            if oldIDs == newIDs {
                // Fast path: identical row structure. Only reconfigure visible cells whose fingerprint changed.
                var changedIndices: [Int] = []
                var needsReuseKindSwap = false
                for idx in 0..<newRows.count {
                    if oldRows[idx].renderingKind != newRows[idx].renderingKind {
                        needsReuseKindSwap = true
                        changedIndices.append(idx)
                    } else if oldRows[idx].fingerprint != newRows[idx].fingerprint {
                        changedIndices.append(idx)
                    }
                }
                self.rows = newRows
                if !changedIndices.isEmpty {
                    let visibleSet = Set(tableView.indexPathsForVisibleRows ?? [])
                    let visibleChangedPaths = changedIndices
                        .map { IndexPath(row: $0, section: 0) }
                        .filter { visibleSet.contains($0) }

                    if needsReuseKindSwap && !visibleChangedPaths.isEmpty {
                        // A message transitioned between nativeText <-> swiftUIRich (e.g. first reaction added).
                        UIView.performWithoutAnimation {
                            tableView.reloadRows(at: visibleChangedPaths, with: .none)
                        }
                    } else if !visibleChangedPaths.isEmpty {
                        var hasRichCellChange = false
                        for indexPath in visibleChangedPaths {
                            if let cell = tableView.cellForRow(at: indexPath) {
                                let row = newRows[indexPath.row]
                                configureCell(cell, for: row)
                                if row.renderingKind != .nativeText {
                                    hasRichCellChange = true
                                }
                            }
                        }
                        if hasRichCellChange {
                            UIView.performWithoutAnimation {
                                tableView.performBatchUpdates(nil, completion: nil)
                            }
                        }
                    }
                }
                if isInitialPopulate || (becameReady && !newRows.isEmpty) {
                    performInitialAnchorIfNeeded(tableView: tableView)
                }
            } else if isPrepend(oldMessageSeqs: oldMessageSeqs, newMessageSeqs: newMessageSeqs) {
                applyPrepend(newRows: newRows, tableView: tableView)
            } else if isPureTailAppend(oldIDs: oldIDs, newIDs: newIDs) {
                let startIdx = oldRows.count
                let insertedPaths = (startIdx..<newRows.count).map { IndexPath(row: $0, section: 0) }
                let oldLastSeq = oldMessageSeqs.last
                let newLastSeq = newMessageSeqs.last
                let latestSeqChanged = newLastSeq != oldLastSeq

                let savedAnchor = !anchorState.isAtBottom
                    ? captureVisibleAnchor(in: tableView, matching: newRows)
                    : nil
                setRows(newRows)
                UIView.performWithoutAnimation {
                    tableView.insertRows(at: insertedPaths, with: .none)
                    if tableView.window != nil {
                        tableView.layoutIfNeeded()
                    }
                    if let savedAnchor, !anchorState.isAtBottom {
                        restoreAnchor(savedAnchor, in: tableView)
                    }
                }
                lastKnownContentHeight = tableView.contentSize.height

                if isInitialPopulate {
                    performInitialAnchorIfNeeded(tableView: tableView)
                } else if anchorState.shouldAutoScrollOnTimelineUpdate(
                    latestSeqChanged: latestSeqChanged || newRows.count > oldRows.count,
                    isInitialReady: false,
                    isGapReset: false
                ) {
                    scrollToBottom(tableView: tableView, animated: tableView.bounds.height > 0)
                }
            } else {
                // Initial populate, gap reset, deletion, or mixed mutation.
                let isGapReset = !oldMessageSeqs.isEmpty
                    && !newMessageSeqs.isEmpty
                    && Set(oldMessageSeqs).isDisjoint(with: Set(newMessageSeqs))
                let anchorBeforeReload = captureVisibleAnchor(in: tableView, matching: newRows)
                let oldLastSeq = oldMessageSeqs.last
                let newLastSeq = newMessageSeqs.last

                setRows(newRows)
                UIView.performWithoutAnimation {
                    tableView.reloadData()
                    if tableView.window != nil {
                        tableView.layoutIfNeeded()
                    }
                }
                lastKnownContentHeight = tableView.contentSize.height

                if isInitialPopulate {
                    performInitialAnchorIfNeeded(tableView: tableView)
                } else if anchorState.shouldAutoScrollOnTimelineUpdate(
                    latestSeqChanged: newLastSeq != oldLastSeq,
                    isInitialReady: becameReady && !newRows.isEmpty,
                    isGapReset: isGapReset
                ) {
                    scrollToBottom(tableView: tableView, animated: false)
                } else if let anchor = anchorBeforeReload, !anchorState.isAtBottom {
                    restoreAnchor(anchor, in: tableView)
                }
            }

            // Explicit jump-to-seq request (search / unread jump / branch root jump).
            if let jumpCmd = newParent.jumpToSeqCommand, jumpCmd.token != lastJumpToSeqToken {
                lastJumpToSeqToken = jumpCmd.token
                scrollToMessage(seq: jumpCmd.seq, in: tableView, animated: jumpCmd.animated)
            } else if let pendingSeq = pendingJumpSeq, rowIndexByID[.message(pendingSeq)] != nil {
                pendingJumpSeq = nil
                scrollToMessage(seq: pendingSeq, in: tableView, animated: false)
            }

            // Explicit scroll-to-bottom request (send message, tap down-arrow, keyboard open while at bottom).
            if newParent.scrollToBottomCommand.token != lastScrollToBottomToken {
                lastScrollToBottomToken = newParent.scrollToBottomCommand.token
                if !rows.isEmpty {
                    scrollToBottom(
                        tableView: tableView,
                        animated: newParent.scrollToBottomCommand.animated && tableView.bounds.height > 0
                    )
                }
            }

            publishViewportStateIfChanged(tableView: tableView)
        }

        private func setRows(_ newRows: [ChatTimelineRow]) {
            self.rows = newRows
            var indexMap: [ChatTimelineRowID: Int] = [:]
            indexMap.reserveCapacity(newRows.count)
            for (idx, row) in newRows.enumerated() {
                indexMap[row.id] = idx
            }
            self.rowIndexByID = indexMap
        }

        private func isPrepend(oldMessageSeqs: [Int], newMessageSeqs: [Int]) -> Bool {
            guard let oldFirst = oldMessageSeqs.first,
                  let newFirst = newMessageSeqs.first,
                  newFirst < oldFirst else { return false }
            return newMessageSeqs.contains(oldFirst)
        }

        private func isPureTailAppend(oldIDs: [ChatTimelineRowID], newIDs: [ChatTimelineRowID]) -> Bool {
            guard !oldIDs.isEmpty, newIDs.count > oldIDs.count else { return false }
            for idx in 0..<oldIDs.count {
                if oldIDs[idx] != newIDs[idx] { return false }
            }
            return true
        }

        private struct VisibleRowAnchor {
            let rowID: ChatTimelineRowID
            let oldMinY: Double
            let oldOffsetY: Double
        }

        private func captureVisibleAnchor(in tableView: UITableView, matching newRows: [ChatTimelineRow]) -> VisibleRowAnchor? {
            guard let visiblePaths = tableView.indexPathsForVisibleRows, !visiblePaths.isEmpty else {
                return nil
            }
            let newIDSet = Set(newRows.map(\.id))
            for indexPath in visiblePaths.sorted() where indexPath.row < rows.count {
                let row = rows[indexPath.row]
                if case .message = row.id, newIDSet.contains(row.id) {
                    let rect = tableView.rectForRow(at: indexPath)
                    return VisibleRowAnchor(
                        rowID: row.id,
                        oldMinY: Double(rect.minY),
                        oldOffsetY: Double(tableView.contentOffset.y)
                    )
                }
            }
            return nil
        }

        private func applyPrepend(newRows: [ChatTimelineRow], tableView: ChatTableView) {
            let anchor = captureVisibleAnchor(in: tableView, matching: newRows)
                ?? rows.first(where: { if case .message = $0.id { return true }; return false }).flatMap { row -> VisibleRowAnchor? in
                    guard let idx = rowIndexByID[row.id] else { return nil }
                    let rect = tableView.rectForRow(at: IndexPath(row: idx, section: 0))
                    return VisibleRowAnchor(
                        rowID: row.id,
                        oldMinY: Double(rect.minY),
                        oldOffsetY: Double(tableView.contentOffset.y)
                    )
                }

            suppressScrollEvents = true
            defer { suppressScrollEvents = false }

            UIView.performWithoutAnimation {
                setRows(newRows)
                tableView.reloadData()
                tableView.layoutIfNeeded()
                if let anchor {
                    restoreAnchor(anchor, in: tableView)
                }
                tableView.layoutIfNeeded()
            }
            lastKnownContentHeight = tableView.contentSize.height
        }

        private func restoreAnchor(_ anchor: VisibleRowAnchor, in tableView: UITableView) {
            guard let newIndex = rowIndexByID[anchor.rowID] else { return }
            let newIndexPath = IndexPath(row: newIndex, section: 0)
            let newRect = tableView.rectForRow(at: newIndexPath)
            let minOffsetY = -Double(tableView.adjustedContentInset.top)
            let maxOffsetY = ChatScrollAnchorStateMachine.bottomContentOffsetY(
                contentHeight: Double(tableView.contentSize.height),
                viewportHeight: Double(tableView.bounds.height),
                topInset: Double(tableView.adjustedContentInset.top),
                bottomInset: Double(tableView.adjustedContentInset.bottom)
            )
            let targetY = ChatScrollAnchorStateMachine.prependContentOffsetY(
                oldAnchorMinY: anchor.oldMinY,
                oldContentOffsetY: anchor.oldOffsetY,
                newAnchorMinY: Double(newRect.minY),
                minOffsetY: minOffsetY,
                maxOffsetY: maxOffsetY
            )
            tableView.setContentOffset(CGPoint(x: 0, y: targetY), animated: false)
        }

        private func performInitialAnchorIfNeeded(tableView: ChatTableView) {
            guard !rows.isEmpty else { return }
            if let jumpCmd = parent.jumpToSeqCommand, jumpCmd.token != lastJumpToSeqToken {
                lastJumpToSeqToken = jumpCmd.token
                hasCompletedInitialAnchor = true
                needsInitialBottomScroll = false
                scrollToMessage(seq: jumpCmd.seq, in: tableView, animated: false)
                return
            }
            if tableView.bounds.height <= 0 {
                needsInitialBottomScroll = true
                return
            }
            hasCompletedInitialAnchor = true
            needsInitialBottomScroll = false
            initialAnchorTimestamp = Date().timeIntervalSinceReferenceDate
            scrollToBottom(tableView: tableView, animated: false)
        }

        private func scrollToBottom(tableView: UITableView, animated: Bool) {
            guard !rows.isEmpty, tableView.bounds.height > 0 else { return }
            if animated {
                let lastIndexPath = IndexPath(row: rows.count - 1, section: 0)
                tableView.scrollToRow(at: lastIndexPath, at: .bottom, animated: true)
                return
            }
            suppressScrollEvents = true
            defer { suppressScrollEvents = false }

            UIView.performWithoutAnimation {
                tableView.layoutIfNeeded()
                let lastIndexPath = IndexPath(row: rows.count - 1, section: 0)
                tableView.scrollToRow(at: lastIndexPath, at: .bottom, animated: false)
                tableView.layoutIfNeeded()
                let bottomY = ChatScrollAnchorStateMachine.bottomContentOffsetY(
                    contentHeight: Double(tableView.contentSize.height),
                    viewportHeight: Double(tableView.bounds.height),
                    topInset: Double(tableView.adjustedContentInset.top),
                    bottomInset: Double(tableView.adjustedContentInset.bottom)
                )
                tableView.setContentOffset(CGPoint(x: 0, y: bottomY), animated: false)
            }
            lastKnownContentHeight = tableView.contentSize.height
            anchorState.isAtBottom = true
        }

        private func scrollToMessage(seq: Int, in tableView: UITableView, animated: Bool) {
            guard let index = rowIndexByID[.message(seq)] else {
                pendingJumpSeq = seq
                return
            }
            pendingJumpSeq = nil
            let indexPath = IndexPath(row: index, section: 0)
            if tableView.bounds.height <= 0 {
                DispatchQueue.main.async { [weak self, weak tableView] in
                    guard let self, let tableView, let idx = self.rowIndexByID[.message(seq)] else { return }
                    tableView.scrollToRow(at: IndexPath(row: idx, section: 0), at: .middle, animated: animated)
                }
                return
            }
            tableView.scrollToRow(at: indexPath, at: .middle, animated: animated)
        }

        // MARK: - Layout & Self-Sizing Tracking

        func handleTableViewLayoutSubviews() {
            guard let tableView else { return }

            // Zero work inside layoutSubviews during active 120Hz user drag/deceleration!
            if anchorState.isUserInteracting {
                return
            }

            let currentBoundsHeight = tableView.bounds.height
            let currentContentHeight = tableView.contentSize.height

            if needsInitialBottomScroll && currentBoundsHeight > 0 && !rows.isEmpty {
                performInitialAnchorIfNeeded(tableView: tableView)
                lastKnownBoundsHeight = currentBoundsHeight
                lastKnownContentHeight = tableView.contentSize.height
                publishViewportStateIfChanged(tableView: tableView)
                return
            }

            recordVisibleRichCellHeights(in: tableView)

            if lastKnownBoundsHeight > 0,
               abs(currentBoundsHeight - lastKnownBoundsHeight) > 0.5,
               anchorState.isAtBottom,
               !anchorState.isJumpingToHistory,
               !rows.isEmpty {
                let bottomY = ChatScrollAnchorStateMachine.bottomContentOffsetY(
                    contentHeight: Double(currentContentHeight),
                    viewportHeight: Double(currentBoundsHeight),
                    topInset: Double(tableView.adjustedContentInset.top),
                    bottomInset: Double(tableView.adjustedContentInset.bottom)
                )
                if abs(Double(tableView.contentOffset.y) - bottomY) > 1.0 {
                    suppressScrollEvents = true
                    tableView.setContentOffset(CGPoint(x: 0, y: bottomY), animated: false)
                    suppressScrollEvents = false
                }
            }
            lastKnownBoundsHeight = currentBoundsHeight

            let withinInitialSettle = (Date().timeIntervalSinceReferenceDate - initialAnchorTimestamp) < 0.35
            if lastKnownContentHeight > 0,
               anchorState.shouldAutoFollowOnContentGrowth(
                   previousContentHeight: Double(lastKnownContentHeight),
                   currentContentHeight: Double(currentContentHeight)
               ) || (withinInitialSettle && anchorState.isAtBottom && !anchorState.isJumpingToHistory && abs(currentContentHeight - lastKnownContentHeight) > 1.0),
               !rows.isEmpty {
                let bottomY = ChatScrollAnchorStateMachine.bottomContentOffsetY(
                    contentHeight: Double(currentContentHeight),
                    viewportHeight: Double(currentBoundsHeight),
                    topInset: Double(tableView.adjustedContentInset.top),
                    bottomInset: Double(tableView.adjustedContentInset.bottom)
                )
                if abs(Double(tableView.contentOffset.y) - bottomY) > 1.0 {
                    suppressScrollEvents = true
                    tableView.setContentOffset(CGPoint(x: 0, y: bottomY), animated: false)
                    suppressScrollEvents = false
                }
            }
            lastKnownContentHeight = currentContentHeight
        }

        private func recordVisibleRichCellHeights(in tableView: UITableView) {
            guard let visiblePaths = tableView.indexPathsForVisibleRows, !visiblePaths.isEmpty else { return }
            let width = currentTableWidth
            let category = contentSizeCategoryKey
            for indexPath in visiblePaths where indexPath.row < rows.count {
                let row = rows[indexPath.row]
                guard row.renderingKind != .nativeText else { continue }
                guard let cell = tableView.cellForRow(at: indexPath) else { continue }
                let measured = Double(cell.bounds.height)
                guard measured >= 20 else { continue }
                let key = ChatRowHeightKey(
                    rowId: row.cacheRowId,
                    fingerprint: row.fingerprint,
                    width: width,
                    contentSizeCategory: category
                )
                ChatRowHeightCache.shared.store(measured, for: key)
            }
        }

        // MARK: - UITableViewDataSource

        func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
            rows.count
        }

        func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
            guard indexPath.row < rows.count else {
                return tableView.dequeueReusableCell(withIdentifier: chatRichCellReuseID, for: indexPath)
            }
            let row = rows[indexPath.row]
            let reuseID: String
            switch row.renderingKind {
            case .nativeText: reuseID = ChatNativeTextMessageCell.reuseID
            case .swiftUIRich: reuseID = chatRichCellReuseID
            case .pending: reuseID = chatPendingCellReuseID
            case .loadEarlier: reuseID = chatLoadEarlierCellReuseID
            }
            let cell = tableView.dequeueReusableCell(withIdentifier: reuseID, for: indexPath)
            configureCell(cell, for: row)
            return cell
        }

        private func configureCell(_ cell: UITableViewCell, for row: ChatTimelineRow) {
            if case .nativeText(let message, let props) = row.kind,
               let nativeCell = cell as? ChatNativeTextMessageCell {
                let layout = ChatNativeTextLayoutEngine.shared.layout(
                    for: props,
                    containerWidth: currentTableWidth,
                    contentSizeCategory: contentSizeCategoryKey
                )
                nativeCell.configure(
                    props: props,
                    layout: layout,
                    callbacks: parent.nativeCallbacks(message),
                    space: parent.space
                )
                return
            }

            cell.selectionStyle = .none
            cell.backgroundColor = .clear
            cell.contentView.backgroundColor = .clear
            let content = parent.rowContent(row)
                .environmentObject(parent.space)
                .environmentObject(parent.audio)
                .environmentObject(parent.pictures)

            cell.contentConfiguration = UIHostingConfiguration {
                content
            }
            .margins(.all, EdgeInsets(top: 8, leading: 16, bottom: 8, trailing: 16))
            .background(Color.clear)
        }

        // MARK: - UITableViewDelegate (Deterministic O(1) heightForRowAt for Native Cells)

        func tableView(_ tableView: UITableView, heightForRowAt indexPath: IndexPath) -> CGFloat {
            guard indexPath.row < rows.count else { return UITableView.automaticDimension }
            let row = rows[indexPath.row]
            if case .nativeText(_, let props) = row.kind {
                return ChatNativeTextLayoutEngine.shared.layout(
                    for: props,
                    containerWidth: currentTableWidth,
                    contentSizeCategory: contentSizeCategoryKey
                ).totalHeight
            }
            return UITableView.automaticDimension
        }

        func tableView(_ tableView: UITableView, estimatedHeightForRowAt indexPath: IndexPath) -> CGFloat {
            guard indexPath.row < rows.count else { return 72 }
            let row = rows[indexPath.row]
            if case .nativeText(_, let props) = row.kind {
                return ChatNativeTextLayoutEngine.shared.layout(
                    for: props,
                    containerWidth: currentTableWidth,
                    contentSizeCategory: contentSizeCategoryKey
                ).totalHeight
            }
            let key = ChatRowHeightKey(
                rowId: row.cacheRowId,
                fingerprint: row.fingerprint,
                width: currentTableWidth,
                contentSizeCategory: contentSizeCategoryKey
            )
            if let cached = ChatRowHeightCache.shared.height(for: key) {
                return CGFloat(cached)
            }
            return CGFloat(row.estimatedHeight)
        }

        func tableView(_ tableView: UITableView, willDisplay cell: UITableViewCell, forRowAt indexPath: IndexPath) {
            guard indexPath.row < rows.count else { return }
            let row = rows[indexPath.row]
            guard row.renderingKind != .nativeText else { return }
            let measured = Double(cell.bounds.height)
            if measured >= 20 {
                let key = ChatRowHeightKey(
                    rowId: row.cacheRowId,
                    fingerprint: row.fingerprint,
                    width: currentTableWidth,
                    contentSizeCategory: contentSizeCategoryKey
                )
                ChatRowHeightCache.shared.store(measured, for: key)
            }
        }

        // MARK: - UITableViewDataSourcePrefetching (Off-Main-Thread Layout + Media Warmup)

        func tableView(_ tableView: UITableView, prefetchRowsAt indexPaths: [IndexPath]) {
            let width = currentTableWidth
            let category = contentSizeCategoryKey
            let bodyPointSize = UIFont.preferredFont(forTextStyle: .body).pointSize
            let api = parent.space.api
            let avatars = parent.space.avatars
            let pictures = parent.pictures
            let roomId = parent.roomId

            for indexPath in indexPaths where indexPath.row < rows.count {
                let row = rows[indexPath.row]
                switch row.kind {
                case .nativeText(_, let props):
                    if ChatNativeTextLayoutEngine.shared.cachedLayout(
                        for: props,
                        containerWidth: width,
                        contentSizeCategory: category
                    ) == nil, prefetchLayoutTasks[row.id] == nil {
                        prefetchLayoutTasks[row.id] = Task.detached(priority: .userInitiated) {
                            guard !Task.isCancelled else { return }
                            _ = ChatNativeTextLayoutEngine.shared.layout(
                                for: props,
                                containerWidth: width,
                                contentSizeCategory: category,
                                bodyPointSize: bodyPointSize
                            )
                        }
                    }
                    if let version = props.avatarVersion, version > 0 {
                        let source = props.avatarSource
                        let botRoom = props.avatarBotRoom
                        avatars.prefetch(props.avatarKey, edge: 144) {
                            try await api.avatar(source, group: false, version: version, botRoom: botRoom)
                        }
                    }

                case .richMessage(let message, let files):
                    for file in files.prefix(4) where file.isImage {
                        let key = file.previewKey(room: roomId, nonce: message.nonce)
                        pictures.prefetch(key, edge: files.count > 1 ? 480 : 720) {
                            try await api.file(roomId, attachment: file, preview: true)
                        }
                    }

                case .pending, .loadEarlier:
                    break
                }
            }
        }

        func tableView(_ tableView: UITableView, cancelPrefetchingForRowsAt indexPaths: [IndexPath]) {
            var cancelPhotoKeys: [String] = []
            let roomId = parent.roomId
            for indexPath in indexPaths where indexPath.row < rows.count {
                let row = rows[indexPath.row]
                if let task = prefetchLayoutTasks.removeValue(forKey: row.id) {
                    task.cancel()
                }
                if case .richMessage(let message, let files) = row.kind {
                    for file in files where file.isImage {
                        cancelPhotoKeys.append(file.previewKey(room: roomId, nonce: message.nonce))
                    }
                }
            }
            if !cancelPhotoKeys.isEmpty {
                parent.pictures.cancelPending(keys: cancelPhotoKeys)
            }
        }

        // MARK: - UIScrollViewDelegate (Zero-Thrash Drag/Deceleration State Lock)

        func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
            anchorState.beginDragging()
        }

        func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
            anchorState.endDragging(willDecelerate: decelerate)
            if !decelerate {
                flushDeferredUpdateIfNeeded()
                if let tableView {
                    publishViewportStateIfChanged(tableView: tableView)
                }
            }
        }

        func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) {
            anchorState.endDecelerating()
            flushDeferredUpdateIfNeeded()
            if let tableView {
                publishViewportStateIfChanged(tableView: tableView)
            }
        }

        func scrollViewDidEndScrollingAnimation(_ scrollView: UIScrollView) {
            flushDeferredUpdateIfNeeded()
            if let tableView {
                publishViewportStateIfChanged(tableView: tableView)
            }
        }

        func scrollViewDidScroll(_ scrollView: UIScrollView) {
            guard !suppressScrollEvents, let tableView else { return }
            let changed = anchorState.updateBottomState(
                contentOffsetY: Double(tableView.contentOffset.y),
                viewportHeight: Double(tableView.bounds.height),
                topInset: Double(tableView.adjustedContentInset.top),
                bottomInset: Double(tableView.adjustedContentInset.bottom),
                contentHeight: Double(tableView.contentSize.height)
            )
            // Only compute latestVisibleSeq & notify SwiftUI when atEnd actually flips or at rest.
            let latestVisible = computeLatestVisibleSeq(in: tableView)
            if changed || latestVisible != lastReportedLatestVisibleSeq || lastReportedAtEnd != anchorState.isAtBottom {
                publishViewportStateIfChanged(tableView: tableView, precomputedLatestVisible: latestVisible)
            }
        }

        private func computeLatestVisibleSeq(in tableView: UITableView) -> Int? {
            guard let latestSeq = parent.latestMessageSeq,
                  let idx = rowIndexByID[.message(latestSeq)] else { return nil }
            let indexPath = IndexPath(row: idx, section: 0)
            guard let visiblePaths = tableView.indexPathsForVisibleRows,
                  visiblePaths.contains(indexPath) else { return nil }
            let rowRect = tableView.rectForRow(at: indexPath)
            guard rowRect.height > 0 else { return nil }
            let visibleTop = tableView.contentOffset.y + tableView.adjustedContentInset.top
            let visibleBottom = tableView.contentOffset.y + tableView.bounds.height - tableView.adjustedContentInset.bottom
            let overlapTop = max(visibleTop, rowRect.minY)
            let overlapBottom = min(visibleBottom, rowRect.maxY)
            let visiblePoints = overlapBottom - overlapTop
            let threshold = min(24.0, max(1.0, Double(rowRect.height) * 0.5))
            return Double(visiblePoints) >= threshold ? latestSeq : nil
        }

        private func publishViewportStateIfChanged(tableView: UITableView, precomputedLatestVisible: Int?? = nil) {
            let atEnd = anchorState.isAtBottom
            let latestVisible = precomputedLatestVisible ?? computeLatestVisibleSeq(in: tableView)
            guard atEnd != lastReportedAtEnd || latestVisible != lastReportedLatestVisibleSeq else { return }
            lastReportedAtEnd = atEnd
            lastReportedLatestVisibleSeq = latestVisible
            let callback = parent.onViewportStateChanged
            DispatchQueue.main.async {
                callback(atEnd, latestVisible)
            }
        }

        // MARK: - Background Tap to Dismiss Keyboard / Emoji

        @objc func handleBackgroundTap() {
            parent.onBackgroundTap()
        }

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            guard gestureRecognizer === backgroundTapGesture else { return true }
            return parent.dismissKeyboardOnTap
        }

        func gestureRecognizer(
            _ gestureRecognizer: UIGestureRecognizer,
            shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
        ) -> Bool {
            true
        }
    }
}
