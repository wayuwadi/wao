import CoreGraphics
import Foundation
import Testing
@testable import WAO

@Suite("DirectMediaRTCTests", .serialized)
struct DirectMediaRTCTests {

    // MARK: - 1. Signaling & LiveKit Token Encoding / Decoding

    @Test func presenceRequestEncodesMatchingServerContract() throws {
        let req = DirectMediaPresenceRequest(
            sessionId: "ios-session-01",
            cameraOn: false,
            screenOn: false,
            audioOn: true,
            watching: true,
            forceTakeoverScreen: nil
        )
        let data = try JSONEncoder().encode(req)
        let dict = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        #expect(dict["sessionId"] as? String == "ios-session-01")
        #expect(dict["cameraOn"] as? Bool == false)
        #expect(dict["screenOn"] as? Bool == false)
        #expect(dict["audioOn"] as? Bool == true)
        #expect(dict["watching"] as? Bool == true)

        let offline = DirectMediaPresenceRequest.offline(sessionId: "ios-session-01")
        #expect(offline.cameraOn == false)
        #expect(offline.screenOn == false)
        #expect(offline.audioOn == false)
        #expect(offline.watching == false)
    }

    @Test func directMediaStateAndLiveKitTokenDecodeAndFallbackURL() throws {
        let stateJSON = """
        {
          "roomId": "dm-42",
          "participants": [
            {
              "memberId": "peer",
              "sessionId": "mac-01",
              "cameraOn": true,
              "screenOn": true,
              "audioOn": true,
              "watching": false,
              "updatedAt": 1798620192000
            }
          ],
          "signalCursor": 99,
          "transportMode": "livekit",
          "callId": "call-01",
          "startedAt": 1798620000000
        }
        """
        let state = try JSONDecoder().decode(DirectMediaStateResponse.self, from: Data(stateJSON.utf8))
        #expect(state.roomId == "dm-42")
        #expect(state.transportMode == "livekit")
        #expect(state.signalCursor == 99)
        #expect(state.callId == "call-01")
        #expect(state.participants.count == 1)
        #expect(state.participants[0].screenOn == true)
        #expect(state.participants[0].cameraOn == true)

        // Valid custom URL from backend is preferred
        let tokenValidJSON = """
        {
          "url": "wss://rtc.custom.example/livekit",
          "token": "jwt-token-abc",
          "roomName": "wao-dm-dm-42",
          "identity": "demo",
          "expiresAt": 1798623600000
        }
        """
        let tokenValid = try JSONDecoder().decode(LiveKitTokenResponse.self, from: Data(tokenValidJSON.utf8))
        #expect(tokenValid.resolvedConnectURL == "wss://rtc.custom.example/livekit")
        #expect(tokenValid.roomName == "wao-dm-dm-42")

        // Blank or non-ws URL falls back to wss://wao.wayuwa.cn/livekit-rtc
        let tokenBlankJSON = """
        {
          "url": "   ",
          "token": "jwt-token-def",
          "roomName": "wao-dm-dm-42",
          "identity": "demo",
          "expiresAt": 1798623600000
        }
        """
        let tokenBlank = try JSONDecoder().decode(LiveKitTokenResponse.self, from: Data(tokenBlankJSON.utf8))
        #expect(tokenBlank.resolvedConnectURL == DirectMediaConstants.fallbackLiveKitURL)
    }

    // MARK: - 2. Stage Zoom (1.0x–3.0x), Bounded Drag, Double-Tap Reset & 90° Landscape Geometry

    @Test func stageTransformClampsZoomAndDragAndResetsCleanly() {
        var transform = DirectMediaStageTransform()
        let contentSize = CGSize(width: 360, height: 600)

        // Clamp upper & lower bounds
        transform.applyPinch(baseScale: 1.0, magnification: 4.5, contentSize: contentSize)
        #expect(transform.scale == 3.0)
        #expect(transform.formattedScaleBadge == "3.0x")
        #expect(transform.isZoomed == true)

        // At 3.0x on 360x600: max offset = ((3 - 1) * size) / 2 = (360, 600)
        transform.applyDrag(baseOffset: .zero, translation: CGSize(width: 900, height: -1200), contentSize: contentSize)
        #expect(transform.offset.width == 360)
        #expect(transform.offset.height == -600)

        // Pinch below 1.0 clamps to 1.0 and zeroes offset
        transform.applyPinch(baseScale: 1.2, magnification: 0.4, contentSize: contentSize)
        #expect(transform.scale == 1.0)
        #expect(transform.offset == .zero)
        #expect(transform.isZoomed == false)

        // Double-tap toggles 1.0x -> 2.0x -> 1.0x
        transform.toggleDoubleTapZoom(contentSize: contentSize)
        #expect(transform.scale == 2.0)
        #expect(transform.formattedScaleBadge == "2.0x")
        transform.applyDrag(baseOffset: .zero, translation: CGSize(width: 100, height: 80), contentSize: contentSize)
        #expect(transform.offset == CGSize(width: 100, height: 80))

        transform.toggleDoubleTapZoom(contentSize: contentSize)
        #expect(transform.scale == 1.0)
        #expect(transform.offset == .zero)
    }

    @Test func landscape90SwapsLogicalDimensionsAndResetsZoom() {
        var transform = DirectMediaStageTransform()
        let portrait = CGSize(width: 393, height: 852)

        #expect(transform.effectiveStageSize(in: portrait) == CGSize(width: 393, height: 852))
        #expect(transform.rotationDegrees == 0.0)

        transform.applyPinch(baseScale: 1.0, magnification: 2.0, contentSize: portrait)
        #expect(transform.scale == 2.0)

        transform.toggleLandscape90()
        #expect(transform.isLandscape90 == true)
        #expect(transform.rotationDegrees == 90.0)
        #expect(transform.scale == 1.0)
        #expect(transform.offset == .zero)
        #expect(transform.effectiveStageSize(in: portrait) == CGSize(width: 852, height: 393))

        transform.toggleLandscape90()
        #expect(transform.isLandscape90 == false)
        #expect(transform.rotationDegrees == 0.0)
    }

    // MARK: - 3. Session Controller State Machine: Join, Mute, Speaker/Bluetooth, Pip Swap & Hangup Leave

    private actor MockSignalingAPI: DirectMediaSignalingAPI {
        private(set) var stateCalls: [String] = []
        private(set) var presenceCalls: [(roomId: String, request: DirectMediaPresenceRequest)] = []
        private(set) var tokenCalls: [String] = []

        var stateResponse: DirectMediaStateResponse? = nil
        var presenceTransportMode: String = "livekit"
        var presenceParticipants: [DirectMediaParticipantState] = [
            DirectMediaParticipantState(
                memberId: "peer",
                sessionId: "mac-01",
                cameraOn: true,
                screenOn: true,
                audioOn: true,
                watching: false,
                updatedAt: 1_798_620_192_000
            )
        ]
        var tokenError: Error? = nil
        let tokenResponse = LiveKitTokenResponse(
            url: "",
            token: "mock-jwt-token",
            roomName: "wao-dm-chat",
            identity: "demo",
            expiresAt: 1_798_623_600_000
        )

        func setStateResponse(_ state: DirectMediaStateResponse?) {
            stateResponse = state
        }

        func setPresenceTransportMode(_ mode: String) {
            presenceTransportMode = mode
        }

        func setTokenError(_ error: Error?) {
            tokenError = error
        }

        func fetchState(roomId: String) async throws -> DirectMediaStateResponse? {
            stateCalls.append(roomId)
            return stateResponse
        }

        func reportPresence(roomId: String, request: DirectMediaPresenceRequest) async throws -> DirectMediaStateResponse {
            presenceCalls.append((roomId, request))
            return DirectMediaStateResponse(
                roomId: roomId,
                participants: presenceParticipants,
                transportMode: presenceTransportMode
            )
        }

        func fetchLiveKitToken(roomId: String) async throws -> LiveKitTokenResponse {
            tokenCalls.append(roomId)
            if let tokenError {
                throw tokenError
            }
            return tokenResponse
        }
    }

    @Test @MainActor func sessionControllerDefaultsMutedOnJoinAndTogglesExplicitMic() async {
        let signaling = MockSignalingAPI()
        let rtc = MockDirectMediaRTCClient()
        let controller = DirectMediaSessionController(
            roomId: "chat",
            peerName: "小雨",
            initialMode: .screen,
            myMemberId: "demo",
            sessionId: "ios-test-01",
            signaling: signaling,
            rtc: rtc,
            heartbeatInterval: 0,
            peerLeaveGraceInterval: 0.05,
            autoDismissDelay: 0
        )

        #expect(controller.phase == .idle)
        #expect(controller.isMuted == true)

        // Join: reports presence with audioOn=false (default muted), requests LiveKit token, never auto-enables mic
        await controller.join()
        #expect(controller.phase == .connected)
        #expect(controller.isMuted == true)
        #expect(controller.connectedURL == DirectMediaConstants.fallbackLiveKitURL)
        #expect(rtc.connectedURLs == [DirectMediaConstants.fallbackLiveKitURL])
        #expect(rtc.connectedTokens == ["mock-jwt-token"])
        #expect(rtc.microphoneStates.isEmpty)
        let joinPresenceCalls = await signaling.presenceCalls
        #expect(joinPresenceCalls.count == 1)
        #expect(joinPresenceCalls[0].request.watching == true)
        #expect(joinPresenceCalls[0].request.audioOn == false)
        #expect(joinPresenceCalls[0].request.cameraOn == false)
        #expect(joinPresenceCalls[0].request.screenOn == false)

        // Primary feed prefers screen share, PiP shows camera, swap works cleanly
        #expect(controller.effectivePrimaryFeed == .screen)
        #expect(controller.secondaryPipFeed == .camera)
        controller.swapPrimaryAndPip()
        #expect(controller.effectivePrimaryFeed == .camera)
        #expect(controller.secondaryPipFeed == .screen)

        // Explicit unmute enables mic & syncs presence audioOn=true
        await controller.toggleMute()
        #expect(controller.isMuted == false)
        #expect(rtc.microphoneStates == [true])
        let unmutePresenceCalls = await signaling.presenceCalls
        #expect(unmutePresenceCalls.last?.request.audioOn == true)

        // Mute again disables mic & syncs presence audioOn=false
        await controller.toggleMute()
        #expect(controller.isMuted == true)
        #expect(rtc.microphoneStates == [true, false])
        let mutePresenceCalls = await signaling.presenceCalls
        #expect(mutePresenceCalls.last?.request.audioOn == false)

        // Speaker / Earpiece toggle & Bluetooth route recognition
        await controller.toggleSpeaker()
        #expect(controller.speakerPreferred == false)
        #expect(controller.audioRoute == .earpiece)

        rtc.simulateAudioRoute(.bluetooth)
        #expect(controller.audioRoute == .bluetooth)
        #expect(controller.audioRoute.label == "蓝牙")

        // Leave / Hangup sends offline presence and disconnects RTC exactly once
        await controller.leave()
        #expect(controller.phase == .disconnected)
        #expect(rtc.disconnectCount == 1)
        let leavePresenceCalls = await signaling.presenceCalls
        #expect(leavePresenceCalls.last?.request == .offline(sessionId: "ios-test-01"))

        // Idempotent second leave does not double-send
        await controller.leave()
        #expect(rtc.disconnectCount == 1)
    }

    // MARK: - 4. Peer End Auto-Dismiss vs Active Unmuted Protection

    @Test @MainActor func pureViewerAutoDismissesWhenPeerEndsAllMedia() async throws {
        let signaling = MockSignalingAPI()
        let rtc = MockDirectMediaRTCClient()
        let controller = DirectMediaSessionController(
            roomId: "chat",
            peerName: "小雨",
            initialMode: .screen,
            myMemberId: "demo",
            sessionId: "ios-viewer-01",
            signaling: signaling,
            rtc: rtc,
            heartbeatInterval: 0,
            peerLeaveGraceInterval: 0.05,
            autoDismissDelay: 0
        )

        var dismissedCount = 0
        controller.onAutoDismiss = { dismissedCount += 1 }

        await controller.join()
        #expect(controller.phase == .connected)
        #expect(controller.isMuted == true)

        // Peer stops screen share, camera, and audio -> server broadcasts only local watching entry
        controller.handleServerState(DirectMediaStateResponse(
            roomId: "chat",
            participants: [
                DirectMediaParticipantState(
                    memberId: "demo",
                    sessionId: "ios-viewer-01",
                    cameraOn: false,
                    screenOn: false,
                    audioOn: false,
                    watching: true
                )
            ],
            transportMode: "livekit"
        ))

        try await Task.sleep(for: .milliseconds(120))
        #expect(controller.phase == .disconnected)
        #expect(controller.endNoticeMessage == DirectMediaConstants.peerEndedScreenShareMessage)
        #expect(dismissedCount == 1)
        #expect(rtc.disconnectCount == 1)
        let calls = await signaling.presenceCalls
        #expect(calls.last?.request == .offline(sessionId: "ios-viewer-01"))
    }

    @Test @MainActor func unmutedSpeakerIsNotKickedWhenPeerStillHasAudioOrStopsScreen() async throws {
        let signaling = MockSignalingAPI()
        let rtc = MockDirectMediaRTCClient()
        let controller = DirectMediaSessionController(
            roomId: "chat",
            peerName: "小雨",
            initialMode: .screen,
            myMemberId: "demo",
            sessionId: "ios-speaker-01",
            signaling: signaling,
            rtc: rtc,
            heartbeatInterval: 0,
            peerLeaveGraceInterval: 0.05,
            autoDismissDelay: 0
        )

        var dismissedCount = 0
        controller.onAutoDismiss = { dismissedCount += 1 }

        await controller.join()
        await controller.toggleMute()
        #expect(controller.isMuted == false)

        // Peer turns off screen share but remains in voice call
        controller.handleServerState(DirectMediaStateResponse(
            roomId: "chat",
            participants: [
                DirectMediaParticipantState(
                    memberId: "peer",
                    sessionId: "mac-01",
                    cameraOn: false,
                    screenOn: false,
                    audioOn: true,
                    watching: true
                ),
                DirectMediaParticipantState(
                    memberId: "demo",
                    sessionId: "ios-speaker-01",
                    cameraOn: false,
                    screenOn: false,
                    audioOn: true,
                    watching: true
                )
            ],
            transportMode: "livekit"
        ))

        // Even if peer mutes briefly while local is actively unmuted, local is never kicked
        controller.handleServerState(DirectMediaStateResponse(
            roomId: "chat",
            participants: [
                DirectMediaParticipantState(
                    memberId: "demo",
                    sessionId: "ios-speaker-01",
                    cameraOn: false,
                    screenOn: false,
                    audioOn: true,
                    watching: true
                )
            ],
            transportMode: "livekit"
        ))

        try await Task.sleep(for: .milliseconds(80))
        #expect(controller.phase == .connected)
        #expect(controller.endNoticeMessage == nil)
        #expect(dismissedCount == 0)
        #expect(rtc.disconnectCount == 0)
    }

    @Test @MainActor func liveKitParticipantDisconnectTriggersGraceAutoDismissForMutedViewer() async throws {
        let signaling = MockSignalingAPI()
        let rtc = MockDirectMediaRTCClient()
        let controller = DirectMediaSessionController(
            roomId: "chat",
            peerName: "小雨",
            initialMode: .screen,
            myMemberId: "demo",
            sessionId: "ios-grace-01",
            signaling: signaling,
            rtc: rtc,
            heartbeatInterval: 0,
            peerLeaveGraceInterval: 0.05,
            autoDismissDelay: 0
        )

        var dismissedCount = 0
        controller.onAutoDismiss = { dismissedCount += 1 }

        await controller.join()
        rtc.simulateRemoteParticipantDisconnected()

        try await Task.sleep(for: .milliseconds(120))
        #expect(controller.phase == .disconnected)
        #expect(controller.endNoticeMessage == DirectMediaConstants.peerEndedScreenShareMessage)
        #expect(dismissedCount == 1)
        let calls = await signaling.presenceCalls
        #expect(calls.last?.request == .offline(sessionId: "ios-grace-01"))
    }

    // MARK: - 5. Takeover, Join Failure Offline Rollback & P2P Guard

    @Test @MainActor func takeoverEventExitsGracefullyWithoutSendingOffline() async throws {
        let signaling = MockSignalingAPI()
        let rtc = MockDirectMediaRTCClient()
        let controller = DirectMediaSessionController(
            roomId: "chat",
            peerName: "小雨",
            initialMode: .screen,
            myMemberId: "demo",
            sessionId: "ios-old-01",
            signaling: signaling,
            rtc: rtc,
            heartbeatInterval: 0,
            peerLeaveGraceInterval: 0.05,
            autoDismissDelay: 0
        )

        var dismissedCount = 0
        controller.onAutoDismiss = { dismissedCount += 1 }

        await controller.join()

        // Mismatched sessionId must be ignored
        controller.handleTakeover(DirectMediaTakeoverEvent(
            roomId: "chat",
            memberId: "demo",
            oldSessionId: "some-other-session",
            newSessionId: "mac-new-01"
        ))
        try await Task.sleep(for: .milliseconds(40))
        #expect(controller.phase == .connected)
        #expect(dismissedCount == 0)

        // Matching oldSessionId triggers graceful exit without reporting offline
        controller.handleTakeover(DirectMediaTakeoverEvent(
            roomId: "chat",
            memberId: "demo",
            oldSessionId: "ios-old-01",
            newSessionId: "mac-new-01",
            reason: "another_device_active",
            seq: 42
        ))
        try await Task.sleep(for: .milliseconds(80))
        #expect(controller.phase == .disconnected)
        #expect(controller.endNoticeMessage == DirectMediaConstants.takeoverNoticeMessage)
        #expect(dismissedCount == 1)
        #expect(rtc.disconnectCount == 1)
        let calls = await signaling.presenceCalls
        #expect(calls.count == 1) // Only the initial join presence; no offline sent on takeover
    }

    @Test @MainActor func joinFailureRollsBackOfflinePresence() async {
        struct TokenFetchError: LocalizedError {
            var errorDescription: String? { "token_boom" }
        }

        let signaling = MockSignalingAPI()
        await signaling.setTokenError(TokenFetchError())
        let rtc = MockDirectMediaRTCClient()
        let controller = DirectMediaSessionController(
            roomId: "chat",
            peerName: "小雨",
            initialMode: .screen,
            myMemberId: "demo",
            sessionId: "ios-fail-01",
            signaling: signaling,
            rtc: rtc,
            heartbeatInterval: 0
        )

        await controller.join()
        if case .failed(let msg) = controller.phase {
            #expect(msg == "token_boom")
        } else {
            Issue.record("Expected failed phase after token error")
        }
        let calls = await signaling.presenceCalls
        #expect(calls.count == 2)
        #expect(calls[0].request.watching == true)
        #expect(calls[1].request == .offline(sessionId: "ios-fail-01"))
    }

    @Test @MainActor func p2pTransportModeShowsFriendlyErrorAndSkipsLiveKitToken() async {
        // Case A: Pre-check fetchState reports p2p -> fails before touching presence or token
        let signalingA = MockSignalingAPI()
        await signalingA.setStateResponse(DirectMediaStateResponse(
            roomId: "chat",
            participants: [],
            transportMode: "p2p"
        ))
        let rtcA = MockDirectMediaRTCClient()
        let controllerA = DirectMediaSessionController(
            roomId: "chat",
            peerName: "小雨",
            initialMode: .screen,
            sessionId: "ios-p2p-a",
            signaling: signalingA,
            rtc: rtcA,
            heartbeatInterval: 0
        )

        await controllerA.join()
        #expect(controllerA.phase == .failed(DirectMediaConstants.unsupportedP2PMessage))
        #expect(await signalingA.tokenCalls.isEmpty)
        #expect(await signalingA.presenceCalls.isEmpty)

        // Case B: fetchState is nil, reportPresence returns p2p -> rolls back offline and skips token
        let signalingB = MockSignalingAPI()
        await signalingB.setPresenceTransportMode("p2p")
        let rtcB = MockDirectMediaRTCClient()
        let controllerB = DirectMediaSessionController(
            roomId: "chat",
            peerName: "小雨",
            initialMode: .screen,
            sessionId: "ios-p2p-b",
            signaling: signalingB,
            rtc: rtcB,
            heartbeatInterval: 0
        )

        await controllerB.join()
        #expect(controllerB.phase == .failed(DirectMediaConstants.unsupportedP2PMessage))
        #expect(await signalingB.tokenCalls.isEmpty)
        let callsB = await signalingB.presenceCalls
        #expect(callsB.count == 2)
        #expect(callsB[1].request == .offline(sessionId: "ios-p2p-b"))
    }

    // MARK: - 6. SSE direct-media Parsing (state & takeover)

    @Test func parseDirectMediaSSEEventsHandlesStateTakeoverAndRejectsInvalid() throws {
        let stateJSON = """
        {
          "roomId": "dm-01",
          "event": "state",
          "data": {
            "participants": [
              {
                "memberId": "peer",
                "sessionId": "mac-99",
                "cameraOn": false,
                "screenOn": true,
                "audioOn": false,
                "watching": true,
                "updatedAt": 1798620200000
              }
            ],
            "transportMode": "livekit",
            "callId": "call-xyz",
            "startedAt": 1798620100000
          }
        }
        """
        let stateEvent = try #require(APIClient.parseSSEEvent(event: "direct-media", data: stateJSON))
        #expect(stateEvent.kind == .directMedia)
        #expect(stateEvent.roomId == "dm-01")
        if case .state(let state)? = stateEvent.directMediaEvent {
            #expect(state.roomId == "dm-01")
            #expect(state.transportMode == "livekit")
            #expect(state.callId == "call-xyz")
            #expect(state.resolvedPeerMode(excluding: "me") == .screen)
        } else {
            Issue.record("Expected directMedia .state event")
        }

        let takeoverJSON = """
        {
          "roomId": "dm-01",
          "event": "takeover",
          "data": {
            "memberId": "me",
            "oldSessionId": "ios-1",
            "newSessionId": "mac-2",
            "reason": "another_device_active",
            "seq": 88
          }
        }
        """
        let takeoverEvent = try #require(APIClient.parseSSEEvent(event: "direct-media", data: takeoverJSON))
        #expect(takeoverEvent.kind == .directMedia)
        if case .takeover(let takeover)? = takeoverEvent.directMediaEvent {
            #expect(takeover.roomId == "dm-01")
            #expect(takeover.oldSessionId == "ios-1")
            #expect(takeover.newSessionId == "mac-2")
            #expect(takeover.seq == 88)
        } else {
            Issue.record("Expected directMedia .takeover event")
        }

        // P2P signal events & malformed payloads are safely ignored
        let signalJSON = #"{"roomId":"dm-01","event":"signal","data":{"kind":"offer","fromSessionId":"s1"}}"#
        #expect(APIClient.parseSSEEvent(event: "direct-media", data: signalJSON) == nil)
        #expect(APIClient.parseSSEEvent(event: "direct-media", data: #"{"roomId":"dm-01","event":"takeover","data":{"oldSessionId":""}}"#) == nil)
        #expect(APIClient.parseSSEEvent(event: "direct-media", data: "not-json") == nil)
    }

    // MARK: - 7. Workspace Real-Time State & Cross-Page Global Alert Deduplication

    @Test @MainActor func workspaceDirectMediaStateAndGlobalAlertLifecycle() {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("wao-dm-ws-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }

        let profile = AuthSession(
            accountId: "acc-dm",
            member: Member(id: "me", name: "我", initial: "我", color: "#4358d6", role: "成员")
        )
        let space = Workspace(profile: profile, api: APIClient(), root: root)
        space.inbox = Inbox(
            rooms: [
                Room(id: "dm-1", title: "", updatedAt: "2026-12-31T14:00:00", direct: true, pinned: false, muted: false, unread: 0, lastSeq: 10, readSeq: 10, joinedSeq: 1, latestUnreadSeq: nil, preview: nil, manualUnread: nil, avatarVersion: nil),
                Room(id: "dm-muted", title: "", updatedAt: "2026-12-31T14:00:00", direct: true, pinned: false, muted: true, unread: 0, lastSeq: 5, readSeq: 5, joinedSeq: 1, latestUnreadSeq: nil, preview: nil, manualUnread: nil, avatarVersion: nil)
            ],
            people: [
                Inbox.Person(roomId: "dm-1", memberId: "me", name: "我", avatarVersion: nil, joinedSeq: 1, readSeq: 10),
                Inbox.Person(roomId: "dm-1", memberId: "peer", name: "娃哥", avatarVersion: nil, joinedSeq: 1, readSeq: 10),
                Inbox.Person(roomId: "dm-muted", memberId: "me", name: "我", avatarVersion: nil, joinedSeq: 1, readSeq: 5),
                Inbox.Person(roomId: "dm-muted", memberId: "peer2", name: "静音好友", avatarVersion: nil, joinedSeq: 1, readSeq: 5)
            ]
        )

        // 1. Muted room never raises a cross-page global alert
        space.applyDirectMediaState(DirectMediaStateResponse(
            roomId: "dm-muted",
            participants: [
                DirectMediaParticipantState(memberId: "peer2", sessionId: "m1", cameraOn: false, screenOn: true, audioOn: false, watching: true)
            ],
            transportMode: "livekit",
            callId: "call-muted"
        ))
        #expect(space.activeDirectCallAlert == nil)

        // 2. Non-muted direct room raises alert while user is outside that chat
        let activeScreenState = DirectMediaStateResponse(
            roomId: "dm-1",
            participants: [
                DirectMediaParticipantState(memberId: "peer", sessionId: "mac-1", cameraOn: false, screenOn: true, audioOn: false, watching: true)
            ],
            transportMode: "livekit",
            callId: "call-live-01",
            startedAt: 1_798_620_000_000
        )
        space.applyDirectMediaState(activeScreenState)
        #expect(space.activeDirectCallAlert?.roomId == "dm-1")
        #expect(space.activeDirectCallAlert?.peerName == "娃哥")
        #expect(space.activeDirectCallAlert?.mode == .screen)
        #expect(space.activeDirectCallAlert?.callKey == "call-live-01")

        // 3. Real-time state takes precedence over timeline fallback (even when timeline has no active bubble)
        let resolvedFromLive = space.activeDirectCallRecord(for: "dm-1", fallbackTimelineMessages: [])
        #expect(resolvedFromLive?.mode == .screen)
        #expect(resolvedFromLive?.status == .active)

        // 4. Dismissing by callId suppresses duplicate re-alerts for the same call
        space.dismissActiveDirectCallAlert()
        #expect(space.activeDirectCallAlert == nil)
        space.applyDirectMediaState(activeScreenState)
        #expect(space.activeDirectCallAlert == nil)

        // 5. A new callId raises a fresh alert, and entering that chat clears the global alert
        let nextCallState = DirectMediaStateResponse(
            roomId: "dm-1",
            participants: [
                DirectMediaParticipantState(memberId: "peer", sessionId: "mac-2", cameraOn: false, screenOn: true, audioOn: false, watching: true)
            ],
            transportMode: "livekit",
            callId: "call-live-02"
        )
        space.applyDirectMediaState(nextCallState)
        #expect(space.activeDirectCallAlert?.callKey == "call-live-02")

        space.updateVisibleChatRoom("dm-1")
        #expect(space.activeDirectCallAlert == nil)

        // 6. When server reports empty participants, stale timeline active bubble is suppressed
        let staleActiveMeta = MessageMeta(
            kind: "direct_call",
            version: 1,
            callId: "call-stale",
            mode: "screen",
            status: "active",
            startedAt: 1_798_600_000_000,
            endedAt: nil,
            durationSec: nil,
            peerJoined: false,
            initiatorId: "peer"
        )
        let staleMessage = Message(
            seq: 9,
            senderId: "peer",
            author: "娃哥",
            body: "共享屏幕中",
            createdAt: "2026-12-31T13:00:00",
            recalled: false,
            revision: 0,
            meta: staleActiveMeta
        )
        space.applyDirectMediaState(DirectMediaStateResponse(
            roomId: "dm-1",
            participants: [],
            transportMode: "livekit"
        ))
        #expect(space.activeDirectCallRecord(for: "dm-1", fallbackTimelineMessages: [staleMessage]) == nil)
    }

    // MARK: - 8. Blind-Review Regression Suite (P1-1, P1-2, P1-3, P2-1, P2-4, P2-5)

    @Test @MainActor func toggleMuteRollsBackOnMicrophonePermissionErrorAndIgnoresWhileConnecting() async {
        struct MicDeniedError: LocalizedError {
            var errorDescription: String? { "mic_denied" }
        }

        let signaling = MockSignalingAPI()
        let rtc = MockDirectMediaRTCClient()
        rtc.microphoneError = MicDeniedError()

        let controller = DirectMediaSessionController(
            roomId: "chat",
            peerName: "小雨",
            initialMode: .screen,
            myMemberId: "demo",
            sessionId: "ios-mic-err",
            signaling: signaling,
            rtc: rtc,
            heartbeatInterval: 0
        )

        // Ignored before connected (.idle)
        await controller.toggleMute()
        #expect(controller.isMuted == true)
        #expect(controller.micErrorMessage == nil)

        await controller.join()
        #expect(controller.phase == .connected)

        // Explicit unmute fails -> reverts to muted, surfaces friendly error, never posts audioOn=true
        await controller.toggleMute()
        #expect(controller.isMuted == true)
        #expect(controller.micErrorMessage == DirectMediaConstants.microphonePermissionFailedMessage)
        #expect(rtc.microphoneStates.isEmpty)
        let calls = await signaling.presenceCalls
        #expect(calls.count == 1)
        #expect(calls[0].request.audioOn == false)
    }

    @Test @MainActor func joinCancellationAndMidJoinLeaveOrTakeoverCleanUpWithoutLeakingConnection() async throws {
        actor DelayedTokenSignaling: DirectMediaSignalingAPI {
            private(set) var presenceCalls: [DirectMediaPresenceRequest] = []
            private var tokenContinuation: CheckedContinuation<LiveKitTokenResponse, Error>?

            func reportPresence(roomId: String, request: DirectMediaPresenceRequest) async throws -> DirectMediaStateResponse {
                presenceCalls.append(request)
                return DirectMediaStateResponse(roomId: roomId, participants: [], transportMode: "livekit")
            }

            func fetchLiveKitToken(roomId: String) async throws -> LiveKitTokenResponse {
                try await withTaskCancellationHandler {
                    try await withCheckedThrowingContinuation { cont in
                        if Task.isCancelled {
                            cont.resume(throwing: CancellationError())
                        } else {
                            self.tokenContinuation = cont
                        }
                    }
                } onCancel: {
                    Task { await self.cancelTokenWait() }
                }
            }

            func cancelTokenWait() {
                if let cont = tokenContinuation {
                    tokenContinuation = nil
                    cont.resume(throwing: CancellationError())
                }
            }

            func resumeToken(_ token: LiveKitTokenResponse) {
                if let cont = tokenContinuation {
                    tokenContinuation = nil
                    cont.resume(returning: token)
                }
            }
        }

        // Case A: Outer task cancellation mid-join rolls back offline and disconnects RTC
        let signalingA = DelayedTokenSignaling()
        let rtcA = MockDirectMediaRTCClient()
        let controllerA = DirectMediaSessionController(
            roomId: "chat",
            peerName: "小雨",
            initialMode: .screen,
            myMemberId: "demo",
            sessionId: "ios-cancel-a",
            signaling: signalingA,
            rtc: rtcA,
            heartbeatInterval: 0
        )

        let joinTaskA = Task { await controllerA.join() }
        try await Task.sleep(for: .milliseconds(40))
        #expect(controllerA.phase == .connecting)
        joinTaskA.cancel()
        await joinTaskA.value

        let callsA = await signalingA.presenceCalls
        #expect(callsA.count == 2)
        #expect(callsA[0].watching == true)
        #expect(callsA[1] == .offline(sessionId: "ios-cancel-a"))
        #expect(rtcA.connectedURLs.isEmpty)
        #expect(rtcA.disconnectCount >= 1)

        // Case B: Mid-join takeover cancels join, never connects LiveKit, never posts offline
        let signalingB = DelayedTokenSignaling()
        let rtcB = MockDirectMediaRTCClient()
        let controllerB = DirectMediaSessionController(
            roomId: "chat",
            peerName: "小雨",
            initialMode: .screen,
            myMemberId: "demo",
            sessionId: "ios-takeover-b",
            signaling: signalingB,
            rtc: rtcB,
            heartbeatInterval: 0,
            autoDismissDelay: 0
        )
        var dismissedB = 0
        controllerB.onAutoDismiss = { dismissedB += 1 }

        let joinTaskB = Task { await controllerB.join() }
        try await Task.sleep(for: .milliseconds(40))
        controllerB.handleTakeover(DirectMediaTakeoverEvent(
            roomId: "chat",
            memberId: "demo",
            oldSessionId: "ios-takeover-b",
            newSessionId: "mac-new-01"
        ))
        await joinTaskB.value
        try await Task.sleep(for: .milliseconds(50))

        #expect(rtcB.connectedURLs.isEmpty)
        #expect(controllerB.endNoticeMessage == DirectMediaConstants.takeoverNoticeMessage)
        #expect(dismissedB == 1)
        let callsB = await signalingB.presenceCalls
        #expect(callsB.count == 1) // Only initial watching presence; zero offline sent on takeover

        // Case C: Mid-join explicit leave() cancels join, sends offline, never connects LiveKit
        let signalingC = DelayedTokenSignaling()
        let rtcC = MockDirectMediaRTCClient()
        let controllerC = DirectMediaSessionController(
            roomId: "chat",
            peerName: "小雨",
            initialMode: .screen,
            myMemberId: "demo",
            sessionId: "ios-leave-c",
            signaling: signalingC,
            rtc: rtcC,
            heartbeatInterval: 0
        )

        let joinTaskC = Task { await controllerC.join() }
        try await Task.sleep(for: .milliseconds(40))
        await controllerC.leave()
        await joinTaskC.value

        #expect(rtcC.connectedURLs.isEmpty)
        #expect(controllerC.phase == .disconnected)
        let callsC = await signalingC.presenceCalls
        #expect(callsC.contains(.offline(sessionId: "ios-leave-c")))
    }

    @Test @MainActor func gracePeriodCancelsOnReconnectTrackRecoveryAndDoesNotKickMutedRemoteOrReconnecting() async throws {
        let signaling = MockSignalingAPI()
        let rtc = MockDirectMediaRTCClient()
        let controller = DirectMediaSessionController(
            roomId: "chat",
            peerName: "小雨",
            initialMode: .screen,
            myMemberId: "demo",
            sessionId: "ios-grace-guard",
            signaling: signaling,
            rtc: rtc,
            heartbeatInterval: 0,
            peerLeaveGraceInterval: 0.08,
            autoDismissDelay: 0
        )
        var dismissed = 0
        controller.onAutoDismiss = { dismissed += 1 }

        await controller.join()
        #expect(controller.phase == .connected)

        // 1. Remote stays in room (hasRemoteParticipant == true) while muting mic with no video -> MUST NOT kick
        rtc.simulateRemoteTracks(DirectMediaRemoteTracksSnapshot(
            hasScreenTrack: false,
            hasCameraTrack: false,
            hasAudioTrack: false,
            hasRemoteParticipant: true,
            remoteParticipantName: "小雨"
        ))
        try await Task.sleep(for: .milliseconds(130))
        #expect(controller.phase == .connected)
        #expect(dismissed == 0)

        // 2. Remote disconnects, then reconnects within grace -> grace cancelled, stays connected
        rtc.simulateRemoteParticipantDisconnected()
        try await Task.sleep(for: .milliseconds(30))
        rtc.simulateRemoteParticipantConnected()
        try await Task.sleep(for: .milliseconds(100))
        #expect(controller.phase == .connected)
        #expect(dismissed == 0)

        // 3. LiveKit enters .reconnecting during grace -> grace cancelled, MUST NOT kick
        rtc.simulateRemoteParticipantDisconnected()
        try await Task.sleep(for: .milliseconds(25))
        rtc.simulatePhase(.reconnecting)
        try await Task.sleep(for: .milliseconds(110))
        #expect(controller.phase == .reconnecting)
        #expect(dismissed == 0)

        // 4. Server state reporting no peer while .reconnecting MUST NOT kick immediately
        controller.handleServerState(DirectMediaStateResponse(
            roomId: "chat",
            participants: [],
            transportMode: "livekit"
        ))
        try await Task.sleep(for: .milliseconds(110))
        #expect(controller.phase == .reconnecting)
        #expect(dismissed == 0)

        // 5. Fallback takeover detection via server state (same memberId, new sessionId) exits without offline
        controller.handleServerState(DirectMediaStateResponse(
            roomId: "chat",
            participants: [
                DirectMediaParticipantState(
                    memberId: "demo",
                    sessionId: "mac-new-session",
                    cameraOn: false,
                    screenOn: false,
                    audioOn: false,
                    watching: true
                )
            ],
            transportMode: "livekit"
        ))
        try await Task.sleep(for: .milliseconds(60))
        #expect(controller.phase == .disconnected)
        #expect(controller.endNoticeMessage == DirectMediaConstants.takeoverNoticeMessage)
        #expect(dismissed == 1)
        let calls = await signaling.presenceCalls
        #expect(calls.count == 1) // No offline reported on state-detected takeover
    }

    @Test @MainActor func workspaceBurstTakeoverFollowedByStatePreservesTakeoverAndRevalidatesMutedInbox() {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("wao-dm-burst-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }

        let profile = AuthSession(
            accountId: "acc-burst",
            member: Member(id: "me", name: "我", initial: "我", color: "#4358d6", role: "成员")
        )
        let space = Workspace(profile: profile, api: APIClient(), root: root)

        let baselineTick = space.directMediaEventTick

        // Simulate server burst: takeover immediately followed by state in the same RunLoop turn
        let takeover = DirectMediaTakeoverEvent(
            roomId: "dm-burst",
            memberId: "me",
            oldSessionId: "ios-old",
            newSessionId: "mac-new",
            reason: "another_device_active",
            seq: 101
        )
        let state = DirectMediaStateResponse(
            roomId: "dm-burst",
            participants: [
                DirectMediaParticipantState(memberId: "peer", sessionId: "peer-1", cameraOn: false, screenOn: true, audioOn: false, watching: true)
            ],
            transportMode: "livekit",
            callId: "call-burst-1"
        )
        space.applyDirectMediaEvent(.takeover(takeover))
        space.applyDirectMediaEvent(.state(state))

        let consumed = space.directMediaEvents(for: "dm-burst", after: baselineTick)
        #expect(consumed.count == 2)
        if case .takeover(let first) = consumed[0].event {
            #expect(first.oldSessionId == "ios-old")
        } else {
            Issue.record("Expected first burst event to be .takeover")
        }
        if case .state(let second) = consumed[1].event {
            #expect(second.callId == "call-burst-1")
        } else {
            Issue.record("Expected second burst event to be .state")
        }

        // Cold-start SSE arrived before inbox loaded -> alert was raised with fallback peerName
        #expect(space.activeDirectCallAlert?.roomId == "dm-burst")

        // Inbox loads and reveals dm-burst is muted -> revalidation immediately clears alert
        space.inbox = Inbox(
            rooms: [
                Room(id: "dm-burst", title: "", updatedAt: "2026-12-31T15:00:00", direct: true, pinned: false, muted: true, unread: 0, lastSeq: 1, readSeq: 1, joinedSeq: 1, latestUnreadSeq: nil, preview: nil, manualUnread: nil, avatarVersion: nil)
            ],
            people: []
        )
        space.revalidateActiveDirectCallAlertAgainstInbox()
        #expect(space.activeDirectCallAlert == nil)
    }
}
