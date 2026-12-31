import CoreGraphics
import Foundation
import Testing
@testable import WAO

@Suite("Wave 8C · AI Lookup Flashcard Review & LiveKit Annotation Overlay")
struct Wave8CFlashcardAndAnnotateTests {
    private func makeWord(
        id: String,
        term: String,
        mastered: Bool = false,
        revision: Int64 = 1
    ) -> WordbookEntry {
        WordbookEntry(
            id: id,
            term: term,
            meaning: "adj. 示例释义\n解释：测试说明。\n搭配：example phrase\n音标：/ˈtɛst/",
            hits: 2,
            revision: revision,
            mastered: mastered
        )
    }

    private func makeIsolatedDefaults() -> (UserDefaults, String) {
        let suiteName = "cn.wayuwa.wao.tests.wave8c.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defaults.removePersistentDomain(forName: suiteName)
        return (defaults, suiteName)
    }

    // MARK: - Feature 1: Spaced-Repetition Engine

    @Test func againRatingRequeuesAtEndAndAppliesTenMinuteCooldown() {
        let w1 = makeWord(id: "w1", term: "idempotent")
        let w2 = makeWord(id: "w2", term: "ephemeral")
        let now: Int64 = 1_700_000_000_000

        let record = VocabReviewEngine.computeNextReviewRecord(
            wordId: w1.id,
            rating: .again,
            previous: VocabReviewRecord(
                wordId: w1.id,
                dueAt: now,
                intervalMs: VocabReviewConstants.dayMs,
                streak: 2,
                lastReviewedAt: now - VocabReviewConstants.dayMs,
                lastRating: .hard
            ),
            nowMs: now
        )
        #expect(record.intervalMs == 10 * 60 * 1_000)
        #expect(record.dueAt == now + 10 * 60 * 1_000)
        #expect(record.streak == 0)
        #expect(record.lastRating == .again)

        let progressed = VocabReviewEngine.applySessionRating(
            queue: [w1, w2],
            currentIndex: 0,
            rating: .again
        )
        #expect(progressed.requeued == true)
        #expect(progressed.nextIndex == 1)
        #expect(progressed.nextQueue.map(\.id) == ["w1", "w2", "w1"])
    }

    @Test func hardRatingProgresses1dTo3dTo7dAndCapsAt7d() {
        let day = VocabReviewConstants.dayMs
        let t0: Int64 = 1_700_000_000_000

        let r1 = VocabReviewEngine.computeNextReviewRecord(wordId: "w1", rating: .hard, previous: nil, nowMs: t0)
        #expect(r1.intervalMs == 1 * day)
        #expect(r1.streak == 1)
        #expect(VocabReviewEngine.formatIntervalLabel(r1.intervalMs) == "1 天后")

        let r2 = VocabReviewEngine.computeNextReviewRecord(wordId: "w1", rating: .hard, previous: r1, nowMs: t0 + day)
        #expect(r2.intervalMs == 3 * day)
        #expect(r2.streak == 2)
        #expect(VocabReviewEngine.formatIntervalLabel(r2.intervalMs) == "3 天后")

        let r3 = VocabReviewEngine.computeNextReviewRecord(wordId: "w1", rating: .hard, previous: r2, nowMs: t0 + 4 * day)
        #expect(r3.intervalMs == 7 * day)
        #expect(r3.streak == 3)
        #expect(VocabReviewEngine.formatIntervalLabel(r3.intervalMs) == "7 天后")

        let r4 = VocabReviewEngine.computeNextReviewRecord(wordId: "w1", rating: .hard, previous: r3, nowMs: t0 + 11 * day)
        #expect(r4.intervalMs == 7 * day)
        #expect(r4.streak == 4)
    }

    @Test func masteredRatingSyncsServerAndUpdatesLocalStore() async throws {
        let (defaults, suite) = makeIsolatedDefaults()
        defer { defaults.removePersistentDomain(forName: suite) }

        let word = makeWord(id: "w-sync", term: "resilient", mastered: false, revision: 4)
        var syncedIds: [String] = []
        let now: Int64 = 1_700_000_500_000

        let outcome = try await VocabReviewEngine.submitRating(
            owner: "acct-alpha",
            word: word,
            rating: .mastered,
            nowMs: now,
            defaults: defaults
        ) { target in
            syncedIds.append(target.id)
        }

        #expect(syncedIds == ["w-sync"])
        #expect(outcome.syncedWord.mastered == true)
        #expect(outcome.syncedWord.revision == 5)
        #expect(outcome.record.lastRating == .mastered)

        let stored = VocabReviewEngine.readStore(owner: "acct-alpha", defaults: defaults)
        #expect(stored["w-sync"]?.lastRating == .mastered)

        // Already mastered word should not trigger redundant server PATCH
        let revisitOutcome = try await VocabReviewEngine.submitRating(
            owner: "acct-alpha",
            word: outcome.syncedWord,
            rating: .mastered,
            nowMs: now + 1000,
            defaults: defaults
        ) { target in
            syncedIds.append(target.id)
        }
        #expect(syncedIds.count == 1)
        #expect(revisitOutcome.syncedWord.revision == 5)
    }

    @Test func userDefaultsStoreIsolatesAccountsAndSupportsAllMasteredRevisit() {
        let (defaults, suite) = makeIsolatedDefaults()
        defer { defaults.removePersistentDomain(forName: suite) }

        let now: Int64 = 1_700_001_000_000
        VocabReviewEngine.recordReview(owner: "user-a", wordId: "w1", rating: .hard, nowMs: now, defaults: defaults)
        VocabReviewEngine.recordReview(owner: "user-b", wordId: "w2", rating: .again, nowMs: now, defaults: defaults)

        let storeA = VocabReviewEngine.readStore(owner: "user-a", defaults: defaults)
        let storeB = VocabReviewEngine.readStore(owner: "user-b", defaults: defaults)
        #expect(storeA.keys.sorted() == ["w1"])
        #expect(storeB.keys.sorted() == ["w2"])

        // All-mastered pool: dueCount == 0, learningCount == 0, mastered revisit returns shuffled pool
        let masteredPool = [
            makeWord(id: "m1", term: "alpha", mastered: true),
            makeWord(id: "m2", term: "beta", mastered: true),
            makeWord(id: "m3", term: "gamma", mastered: true)
        ]
        let dueSummary = VocabReviewEngine.buildReviewQueue(
            words: masteredPool,
            store: storeA,
            mode: .due,
            nowMs: now
        )
        #expect(dueSummary.dueCount == 0)
        #expect(dueSummary.learningCount == 0)
        #expect(dueSummary.masteredCount == 3)
        #expect(dueSummary.queue.isEmpty)

        let revisitSummary = VocabReviewEngine.buildReviewQueue(
            words: masteredPool,
            store: storeA,
            mode: .mastered,
            nowMs: now,
            randomIndex: { _ in 0 }
        )
        #expect(revisitSummary.queue.count == 3)
        #expect(Set(revisitSummary.queue.map(\.id)) == Set(["m1", "m2", "m3"]))
    }

    // MARK: - Feature 2: LiveKit Pointer & Annotation Defensive Parsing & Lifecycle

    private func encodeJSON(_ object: Any) -> Data {
        try! JSONSerialization.data(withJSONObject: object)
    }

    @Test func parsesValidPointerAndAnnotationPackets() {
        let pointerData = encodeJSON([
            "v": 1,
            "kind": "pulse",
            "x": 0.42,
            "y": 0.68,
            "senderName": "小雨",
            "ts": 1_700_000_000_000
        ])
        let pointerPacket = DirectMediaOverlayParser.parse(
            data: pointerData,
            topic: DirectMediaOverlayConstants.pointerTopic
        )
        if case .pointer(let payload) = pointerPacket {
            #expect(payload.kind == .pulse)
            #expect(payload.x == 0.42)
            #expect(payload.y == 0.68)
            #expect(payload.senderName == "小雨")
        } else {
            Issue.record("Expected valid pointer packet")
        }

        let rectData = encodeJSON([
            "v": 1,
            "id": "ann-rect-1",
            "kind": "rect",
            "color": "coral",
            "points": [[0.1, 0.2], [0.6, 0.8]],
            "senderName": "阿林",
            "ts": 1_700_000_000_100
        ])
        let rectPacket = DirectMediaOverlayParser.parse(
            data: rectData,
            topic: DirectMediaOverlayConstants.annotateTopic
        )
        if case .annotation(let payload) = rectPacket {
            #expect(payload.id == "ann-rect-1")
            #expect(payload.kind == .rect)
            #expect(payload.color == .coral)
            #expect(payload.points.count == 2)
        } else {
            Issue.record("Expected valid annotation rect packet")
        }

        let strokeData = encodeJSON([
            "v": 1,
            "id": "ann-stroke-1",
            "kind": "stroke",
            "color": "indigo",
            "points": [[0.1, 0.1], [0.3, 0.4], [0.5, 0.2]],
            "senderName": "小雨",
            "ts": 1_700_000_000_200
        ])
        #expect(DirectMediaOverlayParser.parse(data: strokeData, topic: DirectMediaOverlayConstants.annotateTopic) != nil)
    }

    @Test func dropsMaliciousOversizedOutOfBoundsAndInvalidEnumPackets() {
        // 1. Non-whitelist topic
        let validPointer = encodeJSON([
            "v": 1, "kind": "move", "x": 0.5, "y": 0.5, "senderName": "小雨", "ts": 100
        ])
        #expect(DirectMediaOverlayParser.parse(data: validPointer, topic: "wao-remote-control-v1") == nil)
        #expect(DirectMediaOverlayParser.parse(data: validPointer, topic: nil) == nil)

        // 2. Oversized > 2048 bytes
        let oversized = encodeJSON([
            "v": 1,
            "id": "big",
            "kind": "stroke",
            "color": "amber",
            "points": [[0.1, 0.1], [0.2, 0.2]],
            "senderName": String(repeating: "A", count: 2100),
            "ts": 100
        ])
        #expect(oversized.count > DirectMediaOverlayConstants.maxPayloadBytes)
        #expect(DirectMediaOverlayParser.parse(data: oversized, topic: DirectMediaOverlayConstants.annotateTopic) == nil)

        // 3. > 60 points dropped
        let sixtyOnePoints = (0..<61).map { i in [Double(i) / 60.0, 0.5] }
        let tooManyPoints = encodeJSON([
            "v": 1,
            "id": "too-many",
            "kind": "stroke",
            "color": "amber",
            "points": sixtyOnePoints,
            "senderName": "小雨",
            "ts": 100
        ])
        #expect(DirectMediaOverlayParser.parse(data: tooManyPoints, topic: DirectMediaOverlayConstants.annotateTopic) == nil)

        // 4. Out-of-bounds coordinates (<0 or >1) dropped
        let outOfRangePointer = encodeJSON([
            "v": 1, "kind": "move", "x": 1.05, "y": 0.5, "senderName": "小雨", "ts": 100
        ])
        #expect(DirectMediaOverlayParser.parse(data: outOfRangePointer, topic: DirectMediaOverlayConstants.pointerTopic) == nil)

        let negativeAnnotation = encodeJSON([
            "v": 1, "id": "neg", "kind": "rect", "color": "amber", "points": [[-0.01, 0.2], [0.5, 0.5]], "senderName": "小雨", "ts": 100
        ])
        #expect(DirectMediaOverlayParser.parse(data: negativeAnnotation, topic: DirectMediaOverlayConstants.annotateTopic) == nil)

        // 5. Invalid kind / color / version dropped
        let badKind = encodeJSON([
            "v": 1, "kind": "laser", "x": 0.5, "y": 0.5, "senderName": "小雨", "ts": 100
        ])
        #expect(DirectMediaOverlayParser.parse(data: badKind, topic: DirectMediaOverlayConstants.pointerTopic) == nil)

        let badColor = encodeJSON([
            "v": 1, "id": "bad-c", "kind": "rect", "color": "neon-green", "points": [[0.1, 0.1], [0.5, 0.5]], "senderName": "小雨", "ts": 100
        ])
        #expect(DirectMediaOverlayParser.parse(data: badColor, topic: DirectMediaOverlayConstants.annotateTopic) == nil)

        let badVersion = encodeJSON([
            "v": 2, "kind": "move", "x": 0.5, "y": 0.5, "senderName": "小雨", "ts": 100
        ])
        #expect(DirectMediaOverlayParser.parse(data: badVersion, topic: DirectMediaOverlayConstants.pointerTopic) == nil)
    }

    @Test func overlayLifecycleHandlesClearAndAutoEvictionTimers() {
        var state = DirectMediaOverlayState()
        let t0: Int64 = 10_000

        let pointer = DirectMediaOverlayPacket.pointer(
            DirectMediaPointerPayload(v: 1, kind: .pulse, x: 0.3, y: 0.4, senderName: "小雨", ts: t0)
        )
        let stroke = DirectMediaOverlayPacket.annotation(
            DirectMediaAnnotationPayload(
                v: 1,
                id: "s1",
                kind: .stroke,
                color: .amber,
                points: [DirectMediaNormalizedPoint(x: 0.1, y: 0.2), DirectMediaNormalizedPoint(x: 0.5, y: 0.6)],
                senderName: "小雨",
                ts: t0
            )
        )
        state.apply(pointer, nowMs: t0)
        state.apply(stroke, nowMs: t0)
        #expect(state.activePointer != nil)
        #expect(state.annotations.count == 1)

        // At +1199ms pointer is still alive; at +1200ms pointer is evicted
        state.prune(nowMs: t0 + 1_199)
        #expect(state.activePointer != nil)
        state.prune(nowMs: t0 + 1_200)
        #expect(state.activePointer == nil)
        #expect(state.annotations.count == 1)

        // Annotation holds full opacity until +4200ms, fades across 800ms, evicted at +5000ms
        #expect(state.annotations[0].opacity(at: t0 + 4_200) == 1.0)
        #expect(state.annotations[0].isFading(at: t0 + 4_600) == true)
        #expect(abs(state.annotations[0].opacity(at: t0 + 4_600) - 0.5) < 0.01)
        state.prune(nowMs: t0 + 4_999)
        #expect(state.annotations.count == 1)
        state.prune(nowMs: t0 + 5_000)
        #expect(state.annotations.isEmpty)

        // Explicit clear packets wipe state immediately
        state.apply(pointer, nowMs: t0 + 6_000)
        state.apply(stroke, nowMs: t0 + 6_000)
        state.apply(.pointer(DirectMediaPointerPayload(v: 1, kind: .clear, x: 0, y: 0, senderName: "小雨", ts: t0 + 6_100)), nowMs: t0 + 6_100)
        #expect(state.activePointer == nil)
        #expect(state.annotations.count == 1)

        state.apply(.annotation(DirectMediaAnnotationPayload(v: 1, id: "clr", kind: .clear, color: .amber, points: [], senderName: "小雨", ts: t0 + 6_200)), nowMs: t0 + 6_200)
        #expect(state.annotations.isEmpty)
    }

    @Test @MainActor func sessionControllerClearsOverlayOnLeaveAndDisconnect() async {
        final class StubSignaling: DirectMediaSignalingAPI, @unchecked Sendable {
            func reportPresence(roomId: String, request: DirectMediaPresenceRequest) async throws -> DirectMediaStateResponse {
                DirectMediaStateResponse(roomId: roomId, participants: [], transportMode: "livekit")
            }
            func fetchLiveKitToken(roomId: String) async throws -> LiveKitTokenResponse {
                LiveKitTokenResponse(
                    url: DirectMediaConstants.fallbackLiveKitURL,
                    token: "demo-jwt",
                    roomName: "wao-\(roomId)",
                    identity: "ios-demo",
                    expiresAt: 1_800_000_000_000
                )
            }
        }

        let rtc = MockDirectMediaRTCClient()
        let controller = DirectMediaSessionController(
            roomId: "room-8c",
            peerName: "小雨",
            initialMode: .screen,
            signaling: StubSignaling(),
            rtc: rtc,
            heartbeatInterval: 0
        )
        await controller.join()

        let now: Int64 = 1_700_000_000_000
        for packet in DirectMediaOverlayState.demoPackets(nowMs: now) {
            rtc.simulateDataPacket(packet.data, topic: packet.topic)
        }
        #expect(controller.overlayState.activePointer != nil)
        #expect(controller.overlayState.annotations.count == 3)

        await controller.leave()
        #expect(controller.overlayState.activePointer == nil)
        #expect(controller.overlayState.annotations.isEmpty)
    }
}
