import Foundation
import XCTest
@testable import WAO

final class Wave6VoiceGalleryEvolveTests: XCTestCase {

    // MARK: - 1. PR #440 4-Item P2 Formatting, Semantic Colors & Static Guards

    func testDailyReviewCompactDurationUsesUnifiedChineseUnits() {
        XCTAssertEqual(DailyReviewEngine.formatCompactDuration(seconds: 0), "0分")
        XCTAssertEqual(DailyReviewEngine.formatCompactDuration(seconds: 30), "1分")
        XCTAssertEqual(DailyReviewEngine.formatCompactDuration(seconds: 58 * 60), "58分")
        XCTAssertEqual(DailyReviewEngine.formatCompactDuration(seconds: 3600), "1小时")
        XCTAssertEqual(DailyReviewEngine.formatCompactDuration(seconds: 5 * 3600 + 35 * 60), "5时35分")
        XCTAssertFalse(DailyReviewEngine.formatCompactDuration(seconds: 5 * 3600 + 35 * 60).contains("h"))
        XCTAssertFalse(DailyReviewEngine.formatCompactDuration(seconds: 5 * 3600 + 35 * 60).contains("m"))
    }

    func testDailyReviewPriorityToneResolution() {
        XCTAssertEqual(DailyReviewPriorityTone.resolve(priority: "P0"), .urgent)
        XCTAssertEqual(DailyReviewPriorityTone.resolve(priority: "p0"), .urgent)
        XCTAssertEqual(DailyReviewPriorityTone.resolve(priority: "紧急"), .urgent)
        XCTAssertEqual(DailyReviewPriorityTone.resolve(priority: "P1"), .high)
        XCTAssertEqual(DailyReviewPriorityTone.resolve(priority: "高"), .high)
        XCTAssertEqual(DailyReviewPriorityTone.resolve(priority: "P2"), .medium)
        XCTAssertEqual(DailyReviewPriorityTone.resolve(priority: "中"), .medium)
        XCTAssertEqual(DailyReviewPriorityTone.resolve(priority: "P3"), .low)
        XCTAssertEqual(DailyReviewPriorityTone.resolve(priority: nil), .low)
        XCTAssertEqual(DailyReviewPriorityTone.resolve(priority: ""), .low)
    }

    func testPR440FourP2CleanZeroSourceGuard() throws {
        let testFileURL = URL(fileURLWithPath: #filePath)
        let waoIosDir = testFileURL.deletingLastPathComponent().deletingLastPathComponent()
        let reviewSheet = try String(
            contentsOf: waoIosDir.appendingPathComponent("Sources/Views/DailyReviewSheet.swift"),
            encoding: .utf8
        )

        // P2-1: Unified Chinese duration formatting via DailyReviewEngine.formatCompactDuration
        XCTAssertTrue(reviewSheet.contains("DailyReviewEngine.formatCompactDuration"))
        XCTAssertFalse(reviewSheet.contains("\\(hours)h\\(mins)m"))

        // P2-2: Distinct semantic priority tones
        XCTAssertTrue(reviewSheet.contains("priorityBadgeStyle(for: pr)"))
        XCTAssertTrue(reviewSheet.contains("DailyReviewPriorityTone.resolve"))

        // P2-3: Deduplicated hero title ("复盘概览") & dedicated violet tint (#6D28D9) for 录音纪要
        XCTAssertTrue(reviewSheet.contains("Text(\"复盘概览\")"))
        XCTAssertTrue(reviewSheet.contains("violetText"))
        XCTAssertTrue(reviewSheet.contains("109/255, green: 40/255, blue: 217/255"))

        // P2-4: 0.5pt Color.black.opacity(0.06) top hairline on fixed bottom action bar
        XCTAssertTrue(reviewSheet.contains("Color.black.opacity(0.06)"))
        XCTAssertTrue(reviewSheet.contains(".frame(height: 0.5)"))
    }

    // MARK: - 2. Voice Speed Cycle & Scrubber Progress Math

    func testVoicePlaybackSpeedCycleAndLabels() {
        XCTAssertEqual(VoicePlaybackSpeed.x1.label, "1.0x")
        XCTAssertEqual(VoicePlaybackSpeed.x1.rate, 1.0)
        XCTAssertEqual(VoicePlaybackSpeed.x1.next, .x15)

        XCTAssertEqual(VoicePlaybackSpeed.x15.label, "1.5x")
        XCTAssertEqual(VoicePlaybackSpeed.x15.rate, 1.5)
        XCTAssertEqual(VoicePlaybackSpeed.x15.next, .x2)

        XCTAssertEqual(VoicePlaybackSpeed.x2.label, "2.0x")
        XCTAssertEqual(VoicePlaybackSpeed.x2.rate, 2.0)
        XCTAssertEqual(VoicePlaybackSpeed.x2.next, .x1)
    }

    func testVoicePlaybackProgressClampingSeekingAndFormatting() {
        XCTAssertEqual(VoicePlaybackMath.clampProgress(-0.5), 0)
        XCTAssertEqual(VoicePlaybackMath.clampProgress(0.42), 0.42, accuracy: 0.0001)
        XCTAssertEqual(VoicePlaybackMath.clampProgress(1.8), 1)
        XCTAssertEqual(VoicePlaybackMath.clampProgress(.nan), 0)

        XCTAssertEqual(VoicePlaybackMath.progress(currentTime: 12, duration: 24), 0.5, accuracy: 0.0001)
        XCTAssertEqual(VoicePlaybackMath.progress(currentTime: 10, duration: 0), 0)
        XCTAssertEqual(VoicePlaybackMath.targetTime(progress: 0.25, duration: 24), 6.0, accuracy: 0.0001)
        XCTAssertEqual(VoicePlaybackMath.targetTime(progress: 1.5, duration: 24), 24.0, accuracy: 0.0001)

        XCTAssertEqual(VoicePlaybackMath.formatClock(seconds: 0), "0:00")
        XCTAssertEqual(VoicePlaybackMath.formatClock(seconds: 8.9), "0:08")
        XCTAssertEqual(VoicePlaybackMath.formatClock(seconds: 85), "1:25")
        XCTAssertEqual(VoicePlaybackMath.formatProgressSummary(elapsed: 8, total: 24), "0:08 / 0:24")

        XCTAssertEqual(VoicePlaybackMath.parseDurationSeconds(fromFileName: "voice-24s.m4a"), 24)
        XCTAssertEqual(VoicePlaybackMath.parseDurationSeconds(fromFileName: "voice-18s.wav"), 18)
        XCTAssertNil(VoicePlaybackMath.parseDurationSeconds(fromFileName: "meeting.m4a"))
    }

    // MARK: - 3. Image Gallery Zoom Bounds & Swipe-Down Dismiss Thresholds

    func testImageGalleryZoomBoundsAndDoubleTapToggle() {
        XCTAssertEqual(ImageGalleryGestureMath.minZoomScale, 1.0)
        XCTAssertEqual(ImageGalleryGestureMath.maxZoomScale, 4.0)
        XCTAssertEqual(ImageGalleryGestureMath.clampedZoomScale(0.5), 1.0)
        XCTAssertEqual(ImageGalleryGestureMath.clampedZoomScale(2.5), 2.5)
        XCTAssertEqual(ImageGalleryGestureMath.clampedZoomScale(6.0), 4.0)
        XCTAssertEqual(ImageGalleryGestureMath.clampedZoomScale(.nan), 1.0)

        XCTAssertFalse(ImageGalleryGestureMath.isZoomed(scale: 1.0))
        XCTAssertTrue(ImageGalleryGestureMath.isZoomed(scale: 1.5))

        XCTAssertEqual(ImageGalleryGestureMath.doubleTapTargetScale(currentScale: 1.0), 2.5)
        XCTAssertEqual(ImageGalleryGestureMath.doubleTapTargetScale(currentScale: 2.5), 1.0)

        // Pan clamping within zoomed image bounds
        XCTAssertEqual(ImageGalleryGestureMath.clampedPanOffset(offset: 300, contentSpan: 800, viewportSpan: 400), 200)
        XCTAssertEqual(ImageGalleryGestureMath.clampedPanOffset(offset: -300, contentSpan: 800, viewportSpan: 400), -200)
        XCTAssertEqual(ImageGalleryGestureMath.clampedPanOffset(offset: 50, contentSpan: 300, viewportSpan: 400), 0)
    }

    func testImageGallerySwipeDownDismissThresholdsAndFadeOut() {
        XCTAssertEqual(ImageGalleryGestureMath.dismissBackdropOpacity(dragOffsetY: 0), 1.0, accuracy: 0.001)
        XCTAssertLessThan(ImageGalleryGestureMath.dismissBackdropOpacity(dragOffsetY: 140), 0.7)
        XCTAssertEqual(ImageGalleryGestureMath.dismissBackdropOpacity(dragOffsetY: 400), 0.15, accuracy: 0.001)

        XCTAssertEqual(ImageGalleryGestureMath.dismissPreviewScale(dragOffsetY: 0), 1.0, accuracy: 0.001)
        XCTAssertLessThan(ImageGalleryGestureMath.dismissPreviewScale(dragOffsetY: 150), 0.9)

        // Blocked when zoomed
        XCTAssertFalse(ImageGalleryGestureMath.shouldDismiss(translationY: 140, translationX: 0, predictedEndY: 220, isZoomed: true))
        // Blocked when predominantly horizontal
        XCTAssertFalse(ImageGalleryGestureMath.shouldDismiss(translationY: 80, translationX: 70, predictedEndY: 220, isZoomed: false))
        // Triggered on clear downward drag > 72
        XCTAssertTrue(ImageGalleryGestureMath.shouldDismiss(translationY: 84, translationX: 10, predictedEndY: 100, isZoomed: false))
        // Triggered on fast downward flick
        XCTAssertTrue(ImageGalleryGestureMath.shouldDismiss(translationY: 40, translationX: 5, predictedEndY: 210, isZoomed: false))
        // Not triggered on tiny movement
        XCTAssertFalse(ImageGalleryGestureMath.shouldDismiss(translationY: 20, translationX: 2, predictedEndY: 40, isZoomed: false))
    }

    // MARK: - 4. Auto-Evolve History War Report Merge & Local Persistence

    func testAutoEvolveHistoryMergeDeduplicatesSortsAndPersistsLocally() throws {
        let suiteName = "wao.test.autoevolve.history.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let running = AutoEvolveRun(
            id: "run-active", ownerMemberId: "demo", status: .running, scope: .ios,
            stopAt: "2026-12-31T23:00:00", maxRounds: 5, currentRound: 1, minQuotaPct: 15,
            startedAt: "2026-12-31T20:00:00", updatedAt: "2026-12-31T20:10:00"
        )
        let localOld = AutoEvolveRun(
            id: "run-001", ownerMemberId: "demo", status: .stopped, scope: .polish,
            stopAt: "2026-12-29T23:00:00", maxRounds: 3, currentRound: 2, minQuotaPct: 15,
            stopReason: "MANUAL_STOP",
            summaryMarkdown: "- 旧缓存摘要",
            startedAt: "2026-12-29T20:00:00", endedAt: "2026-12-29T21:10:00", updatedAt: "2026-12-29T21:10:00"
        )
        let localSameIdStale = AutoEvolveRun(
            id: "run-002", ownerMemberId: "demo", status: .completed, scope: .ios,
            stopAt: "2026-12-30T23:00:00", maxRounds: 5, currentRound: 5, minQuotaPct: 15,
            summaryMarkdown: "- 本地旧版本",
            startedAt: "2026-12-30T19:00:00", endedAt: "2026-12-30T22:00:00", updatedAt: "2026-12-30T22:00:00"
        )
        let serverSameIdFresh = AutoEvolveRun(
            id: "run-002", ownerMemberId: "demo", status: .completed, scope: .ios,
            stopAt: "2026-12-30T23:00:00", maxRounds: 5, currentRound: 5, minQuotaPct: 15,
            stopReason: "MAX_ROUNDS_REACHED",
            deliveredPrs: [AutoEvolveDeliveredPr(number: 440, title: "Wave 5 复盘轻卡", sha: "abc1234")],
            summaryMarkdown: "- 服务端最新战报",
            startedAt: "2026-12-30T19:00:00", endedAt: "2026-12-30T22:00:00", updatedAt: "2026-12-30T22:00:00"
        )
        let serverNewest = AutoEvolveRun(
            id: "run-003", ownerMemberId: "demo", status: .completed, scope: .all,
            stopAt: "2026-12-31T12:00:00", maxRounds: 4, currentRound: 4, minQuotaPct: 15,
            stopReason: "DEADLINE_REACHED",
            deliveredPrs: [AutoEvolveDeliveredPr(number: 441, title: "Wave 6 语音与图览", sha: "def5678")],
            summaryMarkdown: "- 最新收口战报",
            startedAt: "2026-12-31T08:00:00", endedAt: "2026-12-31T11:30:00", updatedAt: "2026-12-31T11:30:00"
        )

        AutoEvolveHistoryStore.save([localOld, localSameIdStale, running], memberId: "demo", defaults: defaults)
        let loadedInitial = AutoEvolveHistoryStore.load(memberId: "demo", defaults: defaults)
        XCTAssertEqual(loadedInitial.map(\.id), ["run-002", "run-001"])

        let merged = AutoEvolveHistoryStore.mergeAndPersist(
            serverRecent: [running, serverSameIdFresh, serverNewest],
            memberId: "demo",
            defaults: defaults
        )
        XCTAssertEqual(merged.map(\.id), ["run-003", "run-002", "run-001"])
        XCTAssertEqual(merged[1].deliveredPrs.first?.number, 440)
        XCTAssertEqual(AutoEvolvePresentation.formattedSummaryLines(for: merged[1]), ["服务端最新战报"])

        let reloaded = AutoEvolveHistoryStore.load(memberId: "demo", defaults: defaults)
        XCTAssertEqual(reloaded.map(\.id), ["run-003", "run-002", "run-001"])

        AutoEvolveHistoryStore.clear(memberId: "demo", defaults: defaults)
        XCTAssertTrue(AutoEvolveHistoryStore.load(memberId: "demo", defaults: defaults).isEmpty)
    }

    // MARK: - 5. Hard Baselines Guard

    func testWave6HardBaselinesIntact() throws {
        let testFileURL = URL(fileURLWithPath: #filePath)
        let waoIosDir = testFileURL.deletingLastPathComponent().deletingLastPathComponent()

        let projectYml = try String(contentsOf: waoIosDir.appendingPathComponent("project.yml"), encoding: .utf8)
        XCTAssertTrue(projectYml.contains("INFOPLIST_KEY_UIUserInterfaceStyle: Light"))
        XCTAssertTrue(projectYml.contains("MARKETING_VERSION: 0.9.2"))
        XCTAssertTrue(projectYml.contains("CURRENT_PROJECT_VERSION: 24"))
        XCTAssertTrue(projectYml.contains("PRODUCT_BUNDLE_IDENTIFIER: cn.wayuwa.wao.iphone"))
        XCTAssertTrue(projectYml.contains("INFOPLIST_KEY_NSPhotoLibraryAddUsageDescription"))

        let rootView = try String(contentsOf: waoIosDir.appendingPathComponent("Sources/Views/RootView.swift"), encoding: .utf8)
        let tabCount = rootView.components(separatedBy: ".tabItem {").count - 1
        XCTAssertEqual(tabCount, 5)
    }
}
