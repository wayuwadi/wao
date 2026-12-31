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
        private(set) var presenceCalls: [(roomId: String, request: DirectMediaPresenceRequest)] = []
        private(set) var tokenCalls: [String] = []
        let tokenResponse = LiveKitTokenResponse(
            url: "",
            token: "mock-jwt-token",
            roomName: "wao-dm-chat",
            identity: "demo",
            expiresAt: 1_798_623_600_000
        )

        func reportPresence(roomId: String, request: DirectMediaPresenceRequest) async throws -> DirectMediaStateResponse {
            presenceCalls.append((roomId, request))
            return DirectMediaStateResponse(roomId: roomId, participants: [], transportMode: "livekit")
        }

        func fetchLiveKitToken(roomId: String) async throws -> LiveKitTokenResponse {
            tokenCalls.append(roomId)
            return tokenResponse
        }
    }

    @Test @MainActor func sessionControllerLifecycleAudioRoutesAndHangupLeave() async {
        let signaling = MockSignalingAPI()
        let rtc = MockDirectMediaRTCClient()
        let controller = DirectMediaSessionController(
            roomId: "chat",
            peerName: "小雨",
            initialMode: .screen,
            sessionId: "ios-test-01",
            signaling: signaling,
            rtc: rtc,
            heartbeatInterval: 0
        )

        #expect(controller.phase == .idle)

        // Join: reports presence, requests LiveKit token, connects to fallback URL, enables mic
        await controller.join()
        #expect(controller.phase == .connected)
        #expect(controller.connectedURL == DirectMediaConstants.fallbackLiveKitURL)
        #expect(rtc.connectedURLs == [DirectMediaConstants.fallbackLiveKitURL])
        #expect(rtc.connectedTokens == ["mock-jwt-token"])
        #expect(rtc.microphoneStates == [true])
        let joinPresenceCalls = await signaling.presenceCalls
        #expect(joinPresenceCalls.count == 1)
        #expect(joinPresenceCalls[0].request.watching == true)
        #expect(joinPresenceCalls[0].request.audioOn == true)
        #expect(joinPresenceCalls[0].request.cameraOn == false)
        #expect(joinPresenceCalls[0].request.screenOn == false)

        // Primary feed prefers screen share, PiP shows camera, swap works cleanly
        #expect(controller.effectivePrimaryFeed == .screen)
        #expect(controller.secondaryPipFeed == .camera)
        controller.swapPrimaryAndPip()
        #expect(controller.effectivePrimaryFeed == .camera)
        #expect(controller.secondaryPipFeed == .screen)

        // Mute toggles mic & syncs presence audioOn=false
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
}
