#if DEBUG && (targetEnvironment(simulator) || SWIFT_PACKAGE)
import Foundation
import Testing
@testable import WAO

@Suite("AutoEvolveConsoleTests")
struct AutoEvolveConsoleTests {

    private func makeFixtureClient() -> APIClient {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [FixtureProtocol.self]
        return APIClient(
            baseURL: URL(string: "https://wao.wayuwa.cn")!,
            session: URLSession(configuration: config),
            deviceId: "ios-test-auto-evolve-01"
        )
    }

    // MARK: - 1. Frozen Contract Decoding (auto-evolve-v1)

    @Test func currentResponseDecodesActiveRecentQuotaAndOrcaOnline() throws {
        let json = #"""
        {
          "active": {
            "id": "run-001",
            "ownerMemberId": "demo",
            "status": "RUNNING",
            "scope": "ios",
            "focusPrompt": "清零视觉留档",
            "autoDecide": true,
            "stopAt": "2026-12-30T23:30:00",
            "maxRounds": 6,
            "currentRound": 2,
            "minQuotaPct": 15,
            "dispatchId": "disp-1",
            "stopReason": null,
            "deliveredPrs": [
              {
                "number": 429,
                "title": "Wave 2B iOS 体验拉齐",
                "url": "https://github.com/wayuwadi/wao/pull/429",
                "sha": "1a471736abcdef"
              }
            ],
            "events": [
              { "at": "2026-12-30T21:15:00", "stage": "STARTED", "summary": "已下发至 Orca" },
              { "at": "2026-12-30T21:40:00", "stage": "ROUND_2", "summary": "完成第 2 轮验证" }
            ],
            "summaryMarkdown": null,
            "startedAt": "2026-12-30T21:15:00",
            "endedAt": null,
            "updatedAt": "2026-12-30T21:40:00",
            "orcaOnline": true,
            "notice": null
          },
          "recent": [
            {
              "id": "run-000",
              "ownerMemberId": "demo",
              "status": "COMPLETED",
              "scope": "polish",
              "autoDecide": false,
              "stopAt": "2026-12-29T23:00:00",
              "maxRounds": 3,
              "currentRound": 3,
              "minQuotaPct": 20,
              "stopReason": "MAX_ROUNDS_REACHED",
              "deliveredPrs": [],
              "events": [],
              "summaryMarkdown": "### WAO 自进化收口战报\n- 已完成全部 3 轮",
              "startedAt": "2026-12-29T21:00:00",
              "endedAt": "2026-12-29T22:20:00",
              "updatedAt": "2026-12-29T22:20:00",
              "orcaOnline": true
            }
          ],
          "quotaHint": {
            "agyWeeklyRemainPct": 68,
            "agyFiveHourRemainPct": 82,
            "codexRemainPct": 74
          },
          "orcaOnline": true
        }
        """#

        let decoded = try JSONDecoder().decode(AutoEvolveCurrentResponse.self, from: Data(json.utf8))
        #expect(decoded.orcaOnline == true)
        #expect(decoded.quotaHint.agyWeeklyRemainPct == 68)
        #expect(decoded.quotaHint.agyFiveHourRemainPct == 82)
        #expect(decoded.quotaHint.codexRemainPct == 74)

        let active = try #require(decoded.active)
        #expect(active.id == "run-001")
        #expect(active.status == .running)
        #expect(active.scope == .ios)
        #expect(active.currentRound == 2)
        #expect(active.maxRounds == 6)
        #expect(active.deliveredPrs.count == 1)
        #expect(active.deliveredPrs[0].shortSha == "1a47173")
        #expect(active.events.count == 2)
        #expect(AutoEvolvePresentation.formatEventStage(active.events[1].stage) == "第 2 轮")

        #expect(decoded.recent.count == 1)
        #expect(decoded.recent[0].status == .completed)
        #expect(decoded.recent[0].scope == .polish)
        #expect(AutoEvolvePresentation.formatStopReason(decoded.recent[0].stopReason) == "达到最大演进轮次")
    }

    // MARK: - 2. 4 Immutable Guardrails & 4-Gate Automatic Brake

    @Test func immutableGuardrailsAndFourGateBrakeRulesWorkDeterministically() throws {
        #expect(AutoEvolvePresentation.immutableGuardrails.count == 4)
        let titles = AutoEvolvePresentation.immutableGuardrails.map(\.title)
        #expect(titles.contains("仅限个人 WAO"))
        #expect(titles.contains("必过单测与视觉门禁"))
        #expect(titles.contains("截止前 20–30 分钟自动收口"))
        #expect(titles.contains("随时一键急停与自动战报"))

        let baseNow = try #require(AutoEvolvePresentation.parseTimestamp("2026-12-30T22:00:00"))
        let healthyQuota = AutoEvolveQuotaHint(agyWeeklyRemainPct: 50, agyFiveHourRemainPct: 60, codexRemainPct: 55)
        let running = AutoEvolveRun(
            id: "r1", ownerMemberId: "demo", status: .running, scope: .all,
            stopAt: "2026-12-30T23:30:00", maxRounds: 5, currentRound: 2, minQuotaPct: 15,
            startedAt: "2026-12-30T21:00:00", updatedAt: "2026-12-30T22:00:00"
        )
        #expect(AutoEvolvePresentation.triggeredBrakeGate(run: running, quotaHint: healthyQuota, now: baseNow) == nil)

        // Gate 1: status != RUNNING
        let stopping = AutoEvolveRun(
            id: "r1", ownerMemberId: "demo", status: .stopping, scope: .all,
            stopAt: "2026-12-30T23:30:00", maxRounds: 5, currentRound: 2, minQuotaPct: 15,
            startedAt: "2026-12-30T21:00:00", updatedAt: "2026-12-30T22:00:00"
        )
        #expect(AutoEvolvePresentation.triggeredBrakeGate(run: stopping, quotaHint: healthyQuota, now: baseNow) == .nonRunningStatus)

        // Gate 2: now >= stopAt
        let afterDeadline = try #require(AutoEvolvePresentation.parseTimestamp("2026-12-30T23:35:00"))
        #expect(AutoEvolvePresentation.triggeredBrakeGate(run: running, quotaHint: healthyQuota, now: afterDeadline) == .deadlineReached)

        // Gate 3: currentRound >= maxRounds
        let maxRoundsHit = AutoEvolveRun(
            id: "r1", ownerMemberId: "demo", status: .running, scope: .all,
            stopAt: "2026-12-30T23:30:00", maxRounds: 5, currentRound: 5, minQuotaPct: 15,
            startedAt: "2026-12-30T21:00:00", updatedAt: "2026-12-30T22:00:00"
        )
        #expect(AutoEvolvePresentation.triggeredBrakeGate(run: maxRoundsHit, quotaHint: healthyQuota, now: baseNow) == .maxRoundsReached)

        // Gate 4: quota <= minQuotaPct
        let lowQuota = AutoEvolveQuotaHint(agyWeeklyRemainPct: 40, agyFiveHourRemainPct: 15, codexRemainPct: 60)
        #expect(AutoEvolvePresentation.triggeredBrakeGate(run: running, quotaHint: lowQuota, now: baseNow) == .quotaFloorReached)
    }

    // MARK: - 3. Console Phase & Compact Badge State Transitions

    @Test func consolePhaseAndSettingsCompactBadgeTransitionCleanly() {
        #expect(AutoEvolveCompactBadge.from(active: nil) == .idle)
        #expect(AutoEvolveCompactBadge.idle.label == "空闲")
        #expect(AutoEvolveConsolePhase.resolve(active: nil, selectedSummary: nil) == .idle)

        let running = AutoEvolveRun(
            id: "r-run", ownerMemberId: "demo", status: .running, scope: .all,
            stopAt: "2026-12-30T23:30:00", maxRounds: 5, currentRound: 1, minQuotaPct: 15,
            startedAt: "2026-12-30T21:30:00", updatedAt: "2026-12-30T21:40:00"
        )
        #expect(AutoEvolveCompactBadge.from(active: running) == .running)
        #expect(AutoEvolveCompactBadge.running.label == "运行中")
        #expect(AutoEvolveConsolePhase.resolve(active: running, selectedSummary: nil) == .running(running))

        let stopping = AutoEvolveRun(
            id: "r-run", ownerMemberId: "demo", status: .stopping, scope: .all,
            stopAt: "2026-12-30T23:30:00", maxRounds: 5, currentRound: 2, minQuotaPct: 15,
            stopReason: "MANUAL_STOP",
            startedAt: "2026-12-30T21:30:00", updatedAt: "2026-12-30T21:45:00"
        )
        #expect(AutoEvolveCompactBadge.from(active: stopping) == .stopping)
        #expect(AutoEvolveCompactBadge.stopping.label == "停止中")
        #expect(AutoEvolveConsolePhase.resolve(active: stopping, selectedSummary: nil) == .stopping(stopping))

        let stopped = AutoEvolveRun(
            id: "r-run", ownerMemberId: "demo", status: .stopped, scope: .all,
            stopAt: "2026-12-30T23:30:00", maxRounds: 5, currentRound: 2, minQuotaPct: 15,
            stopReason: "MANUAL_STOP",
            startedAt: "2026-12-30T21:30:00", endedAt: "2026-12-30T21:46:00", updatedAt: "2026-12-30T21:46:00"
        )
        #expect(AutoEvolveCompactBadge.from(active: stopped) == .idle)
        #expect(AutoEvolveConsolePhase.resolve(active: nil, selectedSummary: stopped) == .stoppedSummary(stopped))
    }

    // MARK: - 4. API Round-Trip, 409 Single-Active Conflict, 403 Forbidden & Offline Errors

    @Test func apiClientRoundTripHandlesStartConflictForbiddenStopAndOfflineErrors() async throws {
        FixtureProtocol.resetAutoEvolveFixture()
        defer { FixtureProtocol.resetAutoEvolveFixture() }
        let api = makeFixtureClient()

        // 1. Initial idle state
        let initial = try await api.autoEvolveCurrent()
        #expect(initial.active == nil)
        #expect(initial.orcaOnline == true)
        #expect(initial.quotaHint.agyWeeklyRemainPct == 68)

        // 2. Request validation rejects out-of-range maxRounds
        let badRequest = StartAutoEvolveRequest(durationMinutes: 120, maxRounds: 11, minQuotaPct: 15, scope: .all, autoDecide: true)
        do {
            _ = try await api.startAutoEvolve(badRequest)
            Issue.record("Expected validation error for maxRounds > 10")
        } catch let error as APIError {
            #expect(error.localizedDescription.contains("1–10"))
        }

        // 3. Start valid run
        let validRequest = StartAutoEvolveRequest(
            durationMinutes: 120,
            maxRounds: 5,
            minQuotaPct: 15,
            scope: .all,
            focusPrompt: "验证自进化控制台闭环",
            autoDecide: true
        )
        let started = try await api.startAutoEvolve(validRequest)
        #expect(started.status == .running)
        #expect(started.scope == .all)
        #expect(started.deliveredPrs.count == 2)

        // 4. Duplicate start triggers HTTP 409 conflict
        do {
            _ = try await api.startAutoEvolve(validRequest)
            Issue.record("Expected HTTP 409 single-active conflict")
        } catch let error as APIError {
            if case .autoEvolveConflict = error {
                #expect(!AutoEvolvePresentation.userFacingError(error).isEmpty)
            } else {
                Issue.record("Expected autoEvolveConflict, got \(error)")
            }
        }

        // 5. Cross-member stop triggers HTTP 403 forbidden
        do {
            _ = try await api.stopAutoEvolve(runId: "forbidden-run")
            Issue.record("Expected HTTP 403 forbidden")
        } catch let error as APIError {
            if case .autoEvolveForbidden = error {
                #expect(!AutoEvolvePresentation.userFacingError(error).isEmpty)
            } else {
                Issue.record("Expected autoEvolveForbidden, got \(error)")
            }
        }

        // 6. Stop active run -> STOPPED with MANUAL_STOP summary
        let stopped = try await api.stopAutoEvolve(runId: started.id)
        #expect(stopped.status == .stopped)
        #expect(stopped.stopReason == "MANUAL_STOP")
        #expect(stopped.summaryMarkdown?.contains("收口战报") == true)

        let afterStop = try await api.autoEvolveCurrent()
        #expect(afterStop.active == nil)
        #expect(afterStop.recent.first?.id == started.id)

        // 7. Offline error mapping
        let offlineMsg = AutoEvolvePresentation.userFacingError(URLError(.notConnectedToInternet))
        #expect(offlineMsg.contains("离线"))
    }

    // MARK: - 5. project.yml Hard Baselines Guard

    @Test func projectYmlHardBaselinesRemainUntouched() throws {
        let testsDir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        let projectYmlURL = testsDir.deletingLastPathComponent().appendingPathComponent("project.yml")
        let content = try String(contentsOf: projectYmlURL, encoding: .utf8)

        #expect(content.contains("MARKETING_VERSION: 0.9.2"))
        #expect(content.contains("CURRENT_PROJECT_VERSION: 24"))
        #expect(content.contains("PRODUCT_BUNDLE_IDENTIFIER: cn.wayuwa.wao.iphone"))
        #expect(content.contains("INFOPLIST_KEY_UIUserInterfaceStyle: Light"))
    }
}
#endif
