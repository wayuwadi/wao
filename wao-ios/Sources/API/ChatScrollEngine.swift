import Foundation
import CoreGraphics

// MARK: - Bounded O(1) Thread-Safe LRU Cache

/// Strictly bounded O(1) LRU cache used to move hot-path parsing, height measurement,
/// and decoded media aspect ratios off the 60/120Hz scroll frame without unbounded memory growth.
final class BoundedLRUCache<Key: Hashable, Value>: @unchecked Sendable {
    private final class Node {
        let key: Key
        var value: Value
        var prev: Node?
        var next: Node?

        init(key: Key, value: Value) {
            self.key = key
            self.value = value
        }
    }

    let capacity: Int
    private let lock = NSLock()
    private var map: [Key: Node] = [:]
    private var head: Node?
    private var tail: Node?

    init(capacity: Int) {
        self.capacity = max(1, capacity)
        self.map.reserveCapacity(min(self.capacity, 512))
    }

    var count: Int {
        lock.lock()
        defer { lock.unlock() }
        return map.count
    }

    func get(_ key: Key) -> Value? {
        lock.lock()
        defer { lock.unlock() }
        guard let node = map[key] else { return nil }
        moveToHead(node)
        return node.value
    }

    func set(_ value: Value, for key: Key) {
        lock.lock()
        defer { lock.unlock() }
        if let existing = map[key] {
            existing.value = value
            moveToHead(existing)
            return
        }
        let node = Node(key: key, value: value)
        map[key] = node
        insertAtHead(node)
        if map.count > capacity, let lru = tail {
            removeNode(lru)
            map.removeValue(forKey: lru.key)
        }
    }

    func removeAll() {
        lock.lock()
        defer { lock.unlock() }
        map.removeAll(keepingCapacity: false)
        head = nil
        tail = nil
    }

    private func insertAtHead(_ node: Node) {
        node.prev = nil
        node.next = head
        head?.prev = node
        head = node
        if tail == nil {
            tail = node
        }
    }

    private func removeNode(_ node: Node) {
        let prev = node.prev
        let next = node.next
        if let prev {
            prev.next = next
        } else {
            head = next
        }
        if let next {
            next.prev = prev
        } else {
            tail = prev
        }
        node.prev = nil
        node.next = nil
    }

    private func moveToHead(_ node: Node) {
        guard head !== node else { return }
        removeNode(node)
        insertAtHead(node)
    }
}

// MARK: - Row Height Cache & Estimator

struct ChatRowHeightKey: Hashable, Sendable {
    let rowId: String
    let fingerprint: Int
    let widthBucket: Int
    let contentSizeCategory: String

    init(rowId: String, fingerprint: Int, width: Double, contentSizeCategory: String) {
        self.rowId = rowId
        self.fingerprint = fingerprint
        // Quantize width to 2pt buckets to avoid float jitter invalidations.
        self.widthBucket = Int((width / 2.0).rounded()) * 2
        self.contentSizeCategory = contentSizeCategory
    }
}

final class ChatRowHeightCache: @unchecked Sendable {
    static let shared = ChatRowHeightCache(capacity: 600)

    private let cache: BoundedLRUCache<ChatRowHeightKey, Double>

    init(capacity: Int = 600) {
        self.cache = BoundedLRUCache(capacity: capacity)
    }

    var count: Int { cache.count }

    func height(for key: ChatRowHeightKey) -> Double? {
        cache.get(key)
    }

    func store(_ height: Double, for key: ChatRowHeightKey) {
        guard height.isFinite, height >= 20, height <= 6000 else { return }
        cache.set(height, for: key)
    }

    func clear() {
        cache.removeAll()
    }
}

enum ChatRowHeightEstimator {
    /// Fast O(1) heuristic row height for never-measured rows (e.g. first upward scroll into older pages)
    /// so UITableView estimated heights stay close to true heights and avoid estimation jumps.
    static func estimateMessageHeight(
        message: Message,
        files: [Attachment],
        reactionsCount: Int,
        conversionsCount: Int,
        containerWidth: Double
    ) -> Double {
        if message.recalled || message.isOrcaTwinNotice {
            return 48
        }
        if message.directCallRecord != nil {
            return 96
        }
        if message.weReadQuotePayload != nil {
            return 196
        }

        let effectiveWidth = max(180, min(containerWidth - 96, 300))
        let charsPerLine = max(12.0, effectiveWidth / 15.5)

        var height: Double = 54 // header (author + time) + bubble vertical padding + row margins

        if message.isQuoteDeleted {
            height += 26
        } else if let quote = message.quotePreview, !quote.isEmpty {
            let quoteLines = min(3.0, ceil(Double(quote.count) / max(14.0, charsPerLine)))
            height += quoteLines * 18 + 10
        }

        if message.isAssistantCardMessage {
            height += 76
        }

        if !message.body.isEmpty {
            let explicitNewlines = message.body.reduce(0) { $0 + ($1 == "\n" ? 1 : 0) }
            let wrappedLines = ceil(Double(message.body.count) / charsPerLine)
            let estimatedLines = max(1.0, min(60.0, wrappedLines + Double(explicitNewlines) * 0.7))
            height += estimatedLines * 22.5
        }

        let imageCount = files.filter(\.isImage).count
        let videoCount = files.filter(\.isVideo).count
        let otherFileCount = files.count - imageCount - videoCount

        if imageCount == 1 {
            height += 156
        } else if imageCount == 2 || imageCount == 4 {
            let rows = ceil(Double(imageCount) / 2.0)
            height += rows * 90
        } else if imageCount > 1 {
            let rows = ceil(Double(imageCount) / 3.0)
            height += rows * 94
        }

        if videoCount > 0 {
            height += Double(videoCount) * 156
        }

        if otherFileCount > 0 {
            height += Double(otherFileCount) * 52
        }

        if message.threadSummary?.shouldShowPill == true {
            height += 36
        }
        if conversionsCount > 0 {
            height += 30
        }
        if reactionsCount > 0 {
            height += 40
        }

        return min(max(height, 56), 1200)
    }
}

// MARK: - Media Aspect Cache & Deterministic Placeholder Sizing

struct ChatMediaSize: Equatable, Sendable {
    let width: Double
    let height: Double

    var cgSize: CGSize { CGSize(width: width, height: height) }
}

final class ChatImageSizeCache: @unchecked Sendable {
    static let shared = ChatImageSizeCache(capacity: 512)

    private let cache: BoundedLRUCache<String, ChatMediaSize>

    init(capacity: Int = 512) {
        self.cache = BoundedLRUCache(capacity: capacity)
    }

    var count: Int { cache.count }

    func size(for key: String) -> ChatMediaSize? {
        cache.get(key)
    }

    func store(width: Double, height: Double, for key: String) {
        guard width.isFinite, height.isFinite, width > 0, height > 0 else { return }
        cache.set(ChatMediaSize(width: width, height: height), for: key)
    }

    func clear() {
        cache.removeAll()
    }
}

enum ChatMediaPlaceholderSizing {
    static let classicImageMaxWidth: Double = 218
    static let classicImageMaxHeight: Double = 240
    static let classicImageFallback = ChatMediaSize(width: 186, height: 148)

    static let videoFallback = ChatMediaSize(width: 186, height: 148)

    static let compactSingleMaxWidth: Double = 210
    static let compactSingleMaxHeight: Double = 120
    static let compactSingleMinSide: Double = 44
    static let compactSingleFallback = ChatMediaSize(width: 160, height: 112)

    /// Computes exact deterministic display box for a classic image/video attachment.
    /// When the image's natural size is cached, the placeholder matches the loaded image pixel-for-pixel (0pt jump).
    /// When uncached, reserves a balanced non-zero box (186x148) instead of collapsing to 0pt or small text height.
    static func classicMediaSize(cachedNaturalSize: ChatMediaSize?) -> ChatMediaSize {
        guard let natural = cachedNaturalSize, natural.width > 0, natural.height > 0 else {
            return classicImageFallback
        }
        let scale = min(classicImageMaxWidth / natural.width, classicImageMaxHeight / natural.height)
        let fitW = max(60, min(classicImageMaxWidth, (natural.width * scale).rounded()))
        let fitH = max(60, min(classicImageMaxHeight, (natural.height * scale).rounded()))
        return ChatMediaSize(width: fitW, height: fitH)
    }

    /// Computes exact deterministic display box for a single compact thumbnail tile.
    static func compactSingleSize(cachedNaturalSize: ChatMediaSize?) -> ChatMediaSize {
        guard let natural = cachedNaturalSize, natural.width > 0, natural.height > 0 else {
            return compactSingleFallback
        }
        let scale = min(compactSingleMaxWidth / natural.width, compactSingleMaxHeight / natural.height)
        let fitW = max(compactSingleMinSide, (natural.width * scale).rounded())
        let fitH = max(compactSingleMinSide, (natural.height * scale).rounded())
        return ChatMediaSize(width: fitW, height: fitH)
    }
}

// MARK: - Bounded Parsed Content Cache (Markdown / RichMedia / Links)

final class ChatParsedContentCache: @unchecked Sendable {
    static let shared = ChatParsedContentCache(capacity: 256)

    private struct MarkdownKey: Hashable {
        let body: String
        let richBody: String?
    }

    private struct LinkKey: Hashable {
        let text: String
        let richBody: String?
        let parseMarkdown: Bool
        let allowMailto: Bool
    }

    private struct BubbleSegmentKey: Hashable {
        let seq: Int
        let revision: Int
        let body: String
        let richBody: String?
        let attachmentCount: Int
        let attachmentHash: Int
    }

    private let markdownCache: BoundedLRUCache<MarkdownKey, ChatFormattedDocument>
    private let linkCache: BoundedLRUCache<LinkKey, [TextLinkSegment]>
    private let bubbleSegmentCache: BoundedLRUCache<BubbleSegmentKey, [ChatBubbleSegment]>

    init(capacity: Int = 256) {
        self.markdownCache = BoundedLRUCache(capacity: capacity)
        self.linkCache = BoundedLRUCache(capacity: capacity)
        self.bubbleSegmentCache = BoundedLRUCache(capacity: capacity)
    }

    var markdownCount: Int { markdownCache.count }
    var linkCount: Int { linkCache.count }
    var bubbleSegmentCount: Int { bubbleSegmentCache.count }

    func markdownDocument(
        body: String,
        richBody: String?,
        compute: () -> ChatFormattedDocument
    ) -> ChatFormattedDocument {
        // Avoid caching gigantic payloads (> 32KB) to keep memory footprint lean.
        let totalLen = body.utf8.count + (richBody?.utf8.count ?? 0)
        guard totalLen <= 32_768 else { return compute() }
        let key = MarkdownKey(body: body, richBody: richBody)
        if let hit = markdownCache.get(key) {
            return hit
        }
        let parsed = compute()
        markdownCache.set(parsed, for: key)
        return parsed
    }

    func linkSegments(
        text: String,
        richBody: String?,
        parseMarkdown: Bool,
        allowMailto: Bool,
        compute: () -> [TextLinkSegment]
    ) -> [TextLinkSegment] {
        let totalLen = text.utf8.count + (richBody?.utf8.count ?? 0)
        guard totalLen <= 32_768 else { return compute() }
        let key = LinkKey(
            text: text,
            richBody: richBody,
            parseMarkdown: parseMarkdown,
            allowMailto: allowMailto
        )
        if let hit = linkCache.get(key) {
            return hit
        }
        let parsed = compute()
        linkCache.set(parsed, for: key)
        return parsed
    }

    func bubbleSegments(
        message: Message,
        files: [Attachment],
        compute: () -> [ChatBubbleSegment]
    ) -> [ChatBubbleSegment] {
        let totalLen = message.body.utf8.count + (message.richBody?.utf8.count ?? 0)
        guard totalLen <= 32_768 else { return compute() }
        var hasher = Hasher()
        for file in files {
            hasher.combine(file.seq)
            hasher.combine(file.idx)
            hasher.combine(file.fileName)
            hasher.combine(file.mediaType)
        }
        let key = BubbleSegmentKey(
            seq: message.seq,
            revision: message.revision,
            body: message.body,
            richBody: message.richBody,
            attachmentCount: files.count,
            attachmentHash: hasher.finalize()
        )
        if let hit = bubbleSegmentCache.get(key) {
            return hit
        }
        let parsed = compute()
        bubbleSegmentCache.set(parsed, for: key)
        return parsed
    }

    func clear() {
        markdownCache.removeAll()
        linkCache.removeAll()
        bubbleSegmentCache.removeAll()
    }
}

// MARK: - Scroll Anchor State Machine (Drag/Deceleration Lock & Prepend Physics)

struct ChatScrollAnchorStateMachine: Equatable, Sendable {
    var isAtBottom: Bool = true
    var isUserDragging: Bool = false
    var isUserDecelerating: Bool = false
    var isJumpingToHistory: Bool = false
    var isLoadingEarlier: Bool = false

    /// True whenever the user's finger is touching the scroll view or momentum deceleration is active.
    /// No background event (new message, receipt, presence, async image growth) may steal scroll offset while true.
    var isUserInteracting: Bool {
        isUserDragging || isUserDecelerating
    }

    /// True when table-level mutations (reloadData / performBatchUpdates / insertRows) must be deferred
    /// until dragging and deceleration complete, guaranteeing 0 dropped frames during 120Hz scroll.
    var shouldDeferTableMutation: Bool {
        isUserInteracting
    }

    mutating func beginDragging() {
        isUserDragging = true
        isUserDecelerating = false
    }

    mutating func endDragging(willDecelerate: Bool) {
        isUserDragging = false
        isUserDecelerating = willDecelerate
    }

    mutating func endDecelerating() {
        isUserDecelerating = false
    }

    mutating func updateBottomState(
        contentOffsetY: Double,
        viewportHeight: Double,
        topInset: Double,
        bottomInset: Double,
        contentHeight: Double,
        tolerance: Double = ConversationTimelineLayout.nearBottomTolerance
    ) -> Bool {
        let next = Self.computeAtBottom(
            contentOffsetY: contentOffsetY,
            viewportHeight: viewportHeight,
            topInset: topInset,
            bottomInset: bottomInset,
            contentHeight: contentHeight,
            tolerance: tolerance
        )
        let changed = next != isAtBottom
        isAtBottom = next
        return changed
    }

    static func computeAtBottom(
        contentOffsetY: Double,
        viewportHeight: Double,
        topInset: Double,
        bottomInset: Double,
        contentHeight: Double,
        tolerance: Double = ConversationTimelineLayout.nearBottomTolerance
    ) -> Bool {
        guard viewportHeight > 0 else { return true }
        let visibleHeight = max(0, viewportHeight - topInset - bottomInset)
        if contentHeight <= visibleHeight + tolerance {
            return true
        }
        let visibleBottom = contentOffsetY + viewportHeight - bottomInset
        return visibleBottom >= contentHeight - tolerance
    }

    /// Gate for background arrival / initial open / gap reset auto-scroll.
    func shouldAutoScrollOnTimelineUpdate(
        latestSeqChanged: Bool,
        isInitialReady: Bool,
        isGapReset: Bool
    ) -> Bool {
        guard !isUserInteracting, !isJumpingToHistory, !isLoadingEarlier else {
            return false
        }
        if isInitialReady || isGapReset {
            return true
        }
        return isAtBottom && latestSeqChanged
    }

    /// Gate for async media/card expansion inside the bottom viewport.
    func shouldAutoFollowOnContentGrowth(
        previousContentHeight: Double,
        currentContentHeight: Double
    ) -> Bool {
        guard !isUserInteracting, !isJumpingToHistory, !isLoadingEarlier, isAtBottom else {
            return false
        }
        return currentContentHeight > previousContentHeight + 1.0
    }

    /// Exact physical contentOffset.y that keeps `anchorRow` at the exact same viewport Y coordinate
    /// after older messages are prepended above it.
    static func prependContentOffsetY(
        oldAnchorMinY: Double,
        oldContentOffsetY: Double,
        newAnchorMinY: Double,
        minOffsetY: Double,
        maxOffsetY: Double
    ) -> Double {
        let deltaFromViewportTop = oldAnchorMinY - oldContentOffsetY
        let target = newAnchorMinY - deltaFromViewportTop
        let clampedMax = max(minOffsetY, maxOffsetY)
        return min(max(target, minOffsetY), clampedMax)
    }

    /// Exact bottom contentOffset.y for a UIScrollView / UITableView.
    static func bottomContentOffsetY(
        contentHeight: Double,
        viewportHeight: Double,
        topInset: Double,
        bottomInset: Double
    ) -> Double {
        let minOffsetY = -topInset
        let maxOffsetY = contentHeight + bottomInset - viewportHeight
        return max(minOffsetY, maxOffsetY)
    }
}

// MARK: - Native UIKit Fast-Path Eligibility

enum ChatCellRenderingKind: Equatable, Sendable {
    case nativeText
    case swiftUIRich
    case pending
    case loadEarlier
}

enum ChatNativeEligibility {
    /// Determines whether a message can be rendered by the zero-SwiftUI, zero-AutoLayout
    /// native UIKit cell (`ChatNativeTextMessageCell`) for < 1ms/cell 120Hz scrolling.
    static func canUseNativeTextCell(
        message: Message,
        files: [Attachment],
        reactionsCount: Int,
        conversionsCount: Int
    ) -> Bool {
        // Recalled & twin notice messages stay on rich cell (small count, custom restore button / notice badge).
        guard !message.recalled, !message.isOrcaTwinNotice else { return false }
        // Complex cards, attachments, reactions, conversion badges, and branch pills use isolated rich cell.
        guard files.isEmpty, reactionsCount == 0, conversionsCount == 0 else { return false }
        guard message.threadSummary?.shouldShowPill != true else { return false }
        guard !message.isAssistantCardMessage else { return false }
        guard message.directCallRecord == nil else { return false }
        guard message.weReadQuotePayload == nil else { return false }
        guard GroupNotice(message) == nil else { return false }
        guard ChatCard(body: message.body, rich: message.richBody, files: []) == nil else { return false }
        if let rich = message.richBody, rich.contains("data-chat-attachment") {
            return false
        }
        return true
    }
}

