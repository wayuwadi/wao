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

    // MARK: - 6. auto-evolve-v2-concurrency: 6 Orthogonal Lanes, Backward-Compatible Decoding & Effective Concurrency

    @Test func sixOrthogonalLaneConstantsMatchFrozenContract() {
        let lanes = AutoEvolvePresentation.orthogonalLanes
        #expect(lanes.count == 6)
        #expect(lanes.map(\.id) == [
            "web_ux",
            "perf_stability",
            "ios_native",
            "mac_desktop",
            "server_sync",
            "knowledge_tools"
        ])
        #expect(lanes.map(\.label) == [
            "Web 体验与减噪",
            "性能与稳定性",
            "iOS 原生端",
            "Mac 桌面端",
            "服务端与同步",
            "知识库与效率工具"
        ])
        for lane in lanes {
            #expect(!lane.exclusivePaths.isEmpty)
        }
        #expect(AutoEvolvePresentation.laneDefinition(for: "ios_native")?.exclusivePaths == ["wao-ios/"])
        #expect(AutoEvolvePresentation.laneDefinition(for: "mac_desktop")?.exclusivePaths == ["wao-client/"])
        #expect(AutoEvolvePresentation.laneDefinition(for: "server_sync")?.exclusivePaths == ["wao-server/", "docs/api.md"])
    }

    @Test func legacyV1JsonDecodesWithSafeV2Fallbacks() throws {
        let legacyRunJson = #"""
        {
          "id": "run-legacy-v1",
          "ownerMemberId": "demo",
          "status": "RUNNING",
          "scope": "all",
          "autoDecide": true,
          "stopAt": "2026-12-31T23:00:00",
          "maxRounds": 5,
          "currentRound": 1,
          "minQuotaPct": 15,
          "deliveredPrs": [],
          "events": [],
          "startedAt": "2026-12-31T21:00:00",
          "updatedAt": "2026-12-31T21:10:00",
          "orcaOnline": true
        }
        """#
        let decoded = try JSONDecoder().decode(AutoEvolveRun.self, from: Data(legacyRunJson.utf8))
        #expect(decoded.maxConcurrency == 2)
        #expect(decoded.laneMode == "auto")
        #expect(decoded.resolvedLaneMode == .auto)
        #expect(decoded.lanes.isEmpty)
        #expect(decoded.laneStates.isEmpty)
        #expect(decoded.effectiveConcurrencyCount == 2)
    }

    @Test func v2ConcurrencyAndLaneStatesRoundTripCodable() throws {
        let req = StartAutoEvolveRequest(
            durationMinutes: 120,
            maxRounds: 5,
            minQuotaPct: 15,
            scope: .all,
            focusPrompt: "多线程并行演进",
            autoDecide: true,
            maxConcurrency: 4,
            laneMode: "custom",
            lanes: ["ios_native", "web_ux", "server_sync"]
        )
        let encodedReq = try JSONEncoder().encode(req)
        let decodedReq = try JSONDecoder().decode(StartAutoEvolveRequest.self, from: encodedReq)
        #expect(decodedReq.maxConcurrency == 4)
        #expect(decodedReq.laneMode == "custom")
        #expect(decodedReq.lanes == ["ios_native", "web_ux", "server_sync"])

        let runJson = #"""
        {
          "id": "run-v2-01",
          "ownerMemberId": "demo",
          "status": "RUNNING",
          "scope": "all",
          "autoDecide": true,
          "stopAt": "2026-12-31T23:30:00",
          "maxRounds": 6,
          "currentRound": 2,
          "minQuotaPct": 15,
          "maxConcurrency": 4,
          "laneMode": "custom",
          "lanes": ["ios_native", "web_ux", "server_sync"],
          "laneStates": [
            {
              "lane": "ios_native",
              "label": "iOS 原生端",
              "exclusivePaths": ["wao-ios/"],
              "status": "RUNNING",
              "currentTask": "适配自进化并发泳道与 L2 视觉验证",
              "mergedPrCount": 1,
              "updatedAt": "2026-12-31T21:40:00"
            },
            {
              "lane": "web_ux",
              "label": "Web 体验与减噪",
              "exclusivePaths": ["wao-web/src/components/", "wao-web/src/views/"],
              "status": "COMPLETED",
              "currentTask": "精简工作台噪音",
              "mergedPrCount": 2,
              "updatedAt": "2026-12-31T21:35:00"
            },
            {
              "lane": "server_sync",
              "label": "服务端与同步",
              "exclusivePaths": ["wao-server/", "docs/api.md"],
              "status": "QUEUED",
              "currentTask": "等待并发槽位",
              "mergedPrCount": 0,
              "updatedAt": "2026-12-31T21:30:00"
            }
          ],
          "deliveredPrs": [],
          "events": [],
          "startedAt": "2026-12-31T21:00:00",
          "updatedAt": "2026-12-31T21:40:00",
          "orcaOnline": true
        }
        """#
        let decodedRun = try JSONDecoder().decode(AutoEvolveRun.self, from: Data(runJson.utf8))
        #expect(decodedRun.maxConcurrency == 4)
        #expect(decodedRun.laneMode == "custom")
        #expect(decodedRun.resolvedLaneMode == .custom)
        #expect(decodedRun.lanes == ["ios_native", "web_ux", "server_sync"])
        #expect(decodedRun.effectiveConcurrencyCount == 3)
        #expect(decodedRun.laneStates.count == 3)
        #expect(decodedRun.laneStates[0].status == .running)
        #expect(decodedRun.laneStates[0].mergedPrCount == 1)
        #expect(decodedRun.laneStates[1].status == .completed)
        #expect(decodedRun.laneStates[2].status == .queued)
    }

    @Test func effectiveConcurrencyConvergesCorrectlyForCustomAndAutoModes() {
        // Auto mode follows requested concurrency (clamped 1...6)
        #expect(AutoEvolvePresentation.effectiveConcurrency(requested: 1, laneMode: "auto", selectedLanes: []) == 1)
        #expect(AutoEvolvePresentation.effectiveConcurrency(requested: 2, laneMode: "auto", selectedLanes: []) == 2)
        #expect(AutoEvolvePresentation.effectiveConcurrency(requested: 4, laneMode: "auto", selectedLanes: ["ios_native"]) == 4)
        #expect(AutoEvolvePresentation.effectiveConcurrency(requested: 6, laneMode: "auto", selectedLanes: []) == 6)

        // Custom mode with fewer selected lanes converges to selectedLanes.count (at least 1)
        #expect(AutoEvolvePresentation.effectiveConcurrency(requested: 6, laneMode: "custom", selectedLanes: ["ios_native", "web_ux"]) == 2)
        #expect(AutoEvolvePresentation.effectiveConcurrency(requested: 4, laneMode: "custom", selectedLanes: ["ios_native"]) == 1)
        #expect(AutoEvolvePresentation.effectiveConcurrency(requested: 4, laneMode: "custom", selectedLanes: []) == 1)

        // Custom mode deduplicates lanes
        #expect(AutoEvolvePresentation.effectiveConcurrency(requested: 4, laneMode: "custom", selectedLanes: ["ios_native", "ios_native", " "]) == 1)

        // Custom mode with >= requested lanes stays at requested
        #expect(AutoEvolvePresentation.effectiveConcurrency(requested: 2, laneMode: "custom", selectedLanes: ["ios_native", "web_ux", "server_sync"]) == 2)
    }

    @Test func emergencyStopTransitionsAllActiveLanesAndPreservesTerminalStates() async throws {
        let initialStates: [AutoEvolveLaneStateDto] = [
            AutoEvolveLaneStateDto(lane: "ios_native", status: .running, currentTask: "任务 A", mergedPrCount: 1),
            AutoEvolveLaneStateDto(lane: "web_ux", status: .queued, currentTask: "任务 B", mergedPrCount: 0),
            AutoEvolveLaneStateDto(lane: "server_sync", status: .stopping, currentTask: "任务 C", mergedPrCount: 0),
            AutoEvolveLaneStateDto(lane: "mac_desktop", status: .completed, currentTask: "已完成", mergedPrCount: 2),
            AutoEvolveLaneStateDto(lane: "perf_stability", status: .failed, currentTask: "失败", mergedPrCount: 0)
        ]

        let stoppedStates = AutoEvolvePresentation.applyEmergencyStop(
            to: initialStates,
            updatedAt: "2026-12-31T22:00:00"
        )
        #expect(stoppedStates[0].status == .stopped)
        #expect(stoppedStates[1].status == .stopped)
        #expect(stoppedStates[2].status == .stopped)
        #expect(stoppedStates[3].status == .completed)
        #expect(stoppedStates[4].status == .failed)
        #expect(stoppedStates[0].updatedAt == "2026-12-31T22:00:00")

        // Full API round-trip with custom lanes + emergency stop
        FixtureProtocol.resetAutoEvolveFixture()
        defer { FixtureProtocol.resetAutoEvolveFixture() }
        let api = makeFixtureClient()

        let started = try await api.startAutoEvolve(StartAutoEvolveRequest(
            durationMinutes: 120,
            maxRounds: 5,
            minQuotaPct: 15,
            scope: .all,
            autoDecide: true,
            maxConcurrency: 4,
            laneMode: "custom",
            lanes: ["ios_native", "web_ux", "server_sync"]
        ))
        #expect(started.maxConcurrency == 4)
        #expect(started.laneMode == "custom")
        #expect(started.laneStates.count == 3)
        #expect(started.laneStates.allSatisfy { $0.status == .running })

        let stopped = try await api.stopAutoEvolve(runId: started.id)
        #expect(stopped.status == .stopped)
        #expect(stopped.laneStates.count == 3)
        #expect(stopped.laneStates.allSatisfy { $0.status == .stopped })
    }

    // MARK: - 7. Minimal Denoise: Clean Thread Labels, Dynamic Disclosure Summary & Silent Prefill

    @Test func concurrencyOptionsUseCleanThreadLabelsWithoutSlogans() {
        #expect(AutoEvolveConcurrencyOption.allCases.map(\.label) == [
            "1 线程",
            "2 线程",
            "4 线程",
            "6 线程"
        ])
        for option in AutoEvolveConcurrencyOption.allCases {
            #expect(!option.label.contains("单线"))
            #expect(!option.label.contains("双线"))
            #expect(!option.label.contains("四线"))
            #expect(!option.label.contains("六线"))
        }
    }

    @Test func advancedSummaryReflectsDefaultAndCustomSelectionsDynamically() {
        #expect(AutoEvolvePresentation.consoleSelectableScopes == [.all, .pc, .ios])
        #expect(AutoEvolveScope.all.minimalLabel == "全端")
        #expect(AutoEvolveScope.pc.minimalLabel == "仅 Web")
        #expect(AutoEvolveScope.ios.minimalLabel == "仅 iOS")

        let defaultSummary = AutoEvolvePresentation.advancedSummaryText(
            laneMode: .auto,
            selectedLaneCount: 2,
            minQuotaPct: 15,
            maxRounds: 5,
            scope: .all
        )
        #expect(defaultSummary == "高级设置 · 智能分轨 · 留底 15% · 最多 5 轮 · 全端")

        let customWeb = AutoEvolvePresentation.advancedSummaryText(
            laneMode: .custom,
            selectedLaneCount: 3,
            minQuotaPct: 20,
            maxRounds: 8,
            scope: .pc
        )
        #expect(customWeb == "高级设置 · 自选 3 方向 · 留底 20% · 最多 8 轮 · 仅 Web")

        let customIos = AutoEvolvePresentation.advancedSummaryText(
            laneMode: .auto,
            selectedLaneCount: 0,
            minQuotaPct: 10,
            maxRounds: 3,
            scope: .ios
        )
        #expect(customIos == "高级设置 · 智能分轨 · 留底 10% · 最多 3 轮 · 仅 iOS")
    }

    @Test func lastConfigStorePersistsIsolatesMembersAndPrefillsSilently() throws {
        let suiteName = "wao.test.autoevolve.lastconfig.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        #expect(AutoEvolveLastConfigStore.resolvePrefill(memberId: "alice", recentRuns: [], defaults: defaults) == nil)

        // Sanitizes out-of-range values and invalid lane IDs
        let dirty = AutoEvolveLastConfig(
            scope: .ios,
            maxConcurrency: .quad,
            laneMode: .custom,
            selectedLanes: ["ios_native", "invalid_lane", "ios_native", "WEB_UX"],
            durationPreset: .custom,
            customMinutes: 9999,
            minQuotaPct: 95,
            maxRounds: 0,
            autoDecide: false,
            focusPrompt: "  精简首屏噪音  "
        )
        let saved = AutoEvolveLastConfigStore.save(dirty, memberId: "alice", defaults: defaults)
        #expect(saved.selectedLanes == ["ios_native", "web_ux"])
        #expect(saved.customMinutes == 720)
        #expect(saved.minQuotaPct == 80)
        #expect(saved.maxRounds == 1)
        #expect(saved.focusPrompt == "精简首屏噪音")

        // Isolated per member
        #expect(AutoEvolveLastConfigStore.load(memberId: "bob", defaults: defaults) == nil)
        let loadedAlice = try #require(AutoEvolveLastConfigStore.load(memberId: "alice", defaults: defaults))
        #expect(loadedAlice == saved)

        // Fallback to recentRuns.first when no local config exists
        let recentRun = AutoEvolveRun(
            id: "r-recent-1",
            ownerMemberId: "bob",
            status: .completed,
            scope: .pc,
            focusPrompt: "整理 Web 留白",
            autoDecide: false,
            stopAt: "2026-12-31T14:00:00",
            maxRounds: 8,
            currentRound: 8,
            minQuotaPct: 20,
            startedAt: "2026-12-31T10:00:00",
            endedAt: "2026-12-31T13:20:00",
            updatedAt: "2026-12-31T13:20:00",
            maxConcurrency: 4,
            laneMode: "custom",
            lanes: ["web_ux", "perf_stability"]
        )
        let bobPrefill = try #require(AutoEvolveLastConfigStore.resolvePrefill(
            memberId: "bob",
            recentRuns: [recentRun],
            defaults: defaults
        ))
        #expect(bobPrefill.scope == .pc)
        #expect(bobPrefill.maxConcurrency == .quad)
        #expect(bobPrefill.durationPreset == .m240)
        #expect(bobPrefill.maxRounds == 8)
        #expect(bobPrefill.minQuotaPct == 20)
        #expect(bobPrefill.laneMode == .custom)
        #expect(bobPrefill.selectedLanes == ["web_ux", "perf_stability"])
        #expect(bobPrefill.autoDecide == false)
        #expect(bobPrefill.focusPrompt == "整理 Web 留白")

        // Local saved config takes precedence over recentRuns
        let alicePrefill = try #require(AutoEvolveLastConfigStore.resolvePrefill(
            memberId: "alice",
            recentRuns: [recentRun],
            defaults: defaults
        ))
        #expect(alicePrefill == saved)

        AutoEvolveLastConfigStore.clear(memberId: "alice", defaults: defaults)
        #expect(AutoEvolveLastConfigStore.load(memberId: "alice", defaults: defaults) == nil)
    }
}
#endif
