import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

// MARK: - Light-Mode Chat Top Active Call Banner

struct DirectMediaActiveCallBanner: View {
    let record: DirectCallRecord
    let peerName: String
    let onJoin: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            Circle()
                .fill(DirectCallBubblePalette.liveDotGreen)
                .frame(width: 8, height: 8)
                .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: 1) {
                Text("\(peerName) 正在\(record.mode.activeLabel)")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(DirectCallBubblePalette.primaryInk)
                    .lineLimit(1)
                Text("点击进入高清看屏与双向语音")
                    .font(.caption2)
                    .foregroundStyle(DirectCallBubblePalette.captionInk)
                    .lineLimit(1)
            }

            Spacer(minLength: 8)

            Button(action: onJoin) {
                HStack(spacing: 4) {
                    Image(systemName: record.mode == .screen ? "display" : "video.fill")
                        .font(.system(size: 11, weight: .semibold))
                    Text(record.mode == .screen ? "进入看屏" : "加入通话")
                        .font(.caption.weight(.semibold))
                }
                .foregroundStyle(.white)
                .padding(.horizontal, 13)
                .frame(height: 31)
                .background(DirectCallBubblePalette.liveDotGreen, in: Capsule())
                .contentShape(Rectangle().inset(by: -7))
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("directMediaActiveBannerJoinButton")
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 9)
        .background(Color(red: 240/255, green: 253/255, blue: 244/255))
        .overlay(alignment: .bottom) {
            Rectangle()
                .fill(DirectCallBubblePalette.liveDotGreen.opacity(0.18))
                .frame(height: 0.75)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("directMediaActiveCallBanner")
    }
}

// MARK: - Full-Screen Dark Cinema Stage View (V1: View Screen + Camera + Bidirectional Audio)

struct DirectMediaStageLaunchRequest: Identifiable, Equatable {
    let id = UUID()
    let roomId: String
    let peerName: String
    let mode: DirectCallMode
}

struct DirectMediaStageView: View {
    let roomId: String
    let peerName: String
    let initialMode: DirectCallMode
    let myMemberId: String
    let onDismiss: () -> Void

    @EnvironmentObject private var space: Workspace
    @Environment(\.scenePhase) private var scenePhase
    @StateObject private var controller: DirectMediaSessionController

    @State private var pinchBaseScale: CGFloat = 1.0
    @State private var dragBaseOffset: CGSize = .zero
    @State private var isLeaving = false
    @State private var chromeVisible = true
    @State private var chromeAutoHideToken = 0
    @State private var lastAppliedDirectMediaTick = 0

    private static let stageBackground = Color(red: 17/255, green: 20/255, blue: 29/255) // #11141D
    private static let capsuleSurface = Color(red: 24/255, green: 28/255, blue: 38/255).opacity(0.92)
    private static let hangupRed = Color(red: 220/255, green: 38/255, blue: 38/255)

    init(
        roomId: String,
        peerName: String,
        initialMode: DirectCallMode,
        myMemberId: String = "",
        onDismiss: @escaping () -> Void
    ) {
        self.roomId = roomId
        self.peerName = peerName
        self.initialMode = initialMode
        self.myMemberId = myMemberId
        self.onDismiss = onDismiss

        let useSimulatedRTC: Bool = {
            #if DEBUG && targetEnvironment(simulator)
            let args = ProcessInfo.processInfo.arguments
            return args.contains("-fixture") || args.contains("-livekitStageDemo")
            #else
            return false
            #endif
        }()

        // Instantiate the RTC client lazily inside @StateObject's autoclosure so parent view
        // re-renders never construct or swap in a disconnected LiveKitDirectMediaClient.
        _controller = StateObject(wrappedValue: {
            #if canImport(LiveKit)
            let rtcClient: DirectMediaRTCClient
            if useSimulatedRTC {
                rtcClient = MockDirectMediaRTCClient(
                    initialRemoteTracks: DirectMediaRemoteTracksSnapshot(
                        hasScreenTrack: true,
                        hasCameraTrack: true,
                        hasAudioTrack: true,
                        hasRemoteParticipant: true,
                        remoteParticipantName: "\(peerName) · MacBook Pro"
                    )
                )
            } else {
                rtcClient = LiveKitDirectMediaClient()
            }
            #else
            let rtcClient: DirectMediaRTCClient = MockDirectMediaRTCClient(
                initialRemoteTracks: DirectMediaRemoteTracksSnapshot(
                    hasScreenTrack: true,
                    hasCameraTrack: true,
                    hasAudioTrack: true,
                    hasRemoteParticipant: true,
                    remoteParticipantName: "\(peerName) · MacBook Pro"
                )
            )
            #endif
            return DirectMediaSessionController(
                roomId: roomId,
                peerName: peerName,
                initialMode: initialMode,
                myMemberId: myMemberId,
                rtc: rtcClient
            )
        }())
    }

    private var isAutoHideSuppressedForDemo: Bool {
        #if DEBUG && targetEnvironment(simulator)
        return ProcessInfo.processInfo.arguments.contains("-livekitStageDemo")
        #else
        return false
        #endif
    }

    private var shouldKeepChromeVisible: Bool {
        controller.transform.isZoomed
            || controller.phase != .connected
            || controller.effectivePrimaryFeed == nil
            || controller.endNoticeMessage != nil
    }

    private var effectiveChromeVisible: Bool {
        shouldKeepChromeVisible || chromeVisible
    }

    private func updateIdleTimer(active: Bool) {
        #if canImport(UIKit)
        UIApplication.shared.isIdleTimerDisabled = active
        #endif
    }

    private func bumpChromeTimer() {
        chromeVisible = true
        chromeAutoHideToken += 1
    }

    var body: some View {
        ZStack {
            Self.stageBackground
                .ignoresSafeArea()

            GeometryReader { safeProxy in
                let safeInsets = safeProxy.safeAreaInsets
                let portraitSize = CGSize(
                    width: safeProxy.size.width + safeInsets.leading + safeInsets.trailing,
                    height: safeProxy.size.height + safeInsets.top + safeInsets.bottom
                )
                let logicalSize = controller.transform.effectiveStageSize(in: portraitSize)
                // In 90° clockwise rotation, logical leading maps to physical top (Dynamic Island)
                // and logical trailing maps to physical bottom (Home Indicator + 55pt corner radius).
                let leadingInset: CGFloat = controller.transform.isLandscape90
                    ? max(safeInsets.top + 8, 28)
                    : 16
                let trailingInset: CGFloat = controller.transform.isLandscape90
                    ? max(safeInsets.bottom + 14, 48)
                    : 16
                let topInset: CGFloat = controller.transform.isLandscape90
                    ? 16
                    : max(safeInsets.top + 10, 24)
                let bottomInset: CGFloat = controller.transform.isLandscape90
                    ? 16
                    : max(safeInsets.bottom + 16, 28)

                stageContent(
                    logicalSize: logicalSize,
                    leadingInset: leadingInset,
                    trailingInset: trailingInset,
                    topInset: topInset,
                    bottomInset: bottomInset
                )
                .frame(width: logicalSize.width, height: logicalSize.height)
                .rotationEffect(.degrees(controller.transform.rotationDegrees))
                .position(
                    x: portraitSize.width / 2.0 - safeInsets.leading,
                    y: portraitSize.height / 2.0 - safeInsets.top
                )
                .animation(.easeInOut(duration: 0.24), value: controller.transform.isLandscape90)
            }
        }
        .statusBarHidden(true)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("directMediaStage")
        .onAppear {
            lastAppliedDirectMediaTick = space.directMediaEventTick
            updateIdleTimer(active: scenePhase == .active)
            controller.onAutoDismiss = {
                guard !isLeaving else { return }
                isLeaving = true
                updateIdleTimer(active: false)
                onDismiss()
            }
        }
        .onChange(of: scenePhase) { _, newPhase in
            updateIdleTimer(active: newPhase == .active && !isLeaving)
        }
        .onChange(of: space.directMediaEventTick) {
            let events = space.directMediaEvents(for: roomId, after: lastAppliedDirectMediaTick)
            lastAppliedDirectMediaTick = space.directMediaEventTick
            for entry in events {
                switch entry.event {
                case .state(let state):
                    controller.handleServerState(state)
                case .takeover(let takeover):
                    controller.handleTakeover(takeover)
                }
            }
        }
        .task(id: "\(chromeAutoHideToken)-\(chromeVisible)-\(shouldKeepChromeVisible)") {
            guard chromeVisible, !shouldKeepChromeVisible, !isAutoHideSuppressedForDemo else { return }
            do {
                try await Task.sleep(for: .seconds(DirectMediaConstants.hudAutoHideSeconds))
                guard !Task.isCancelled, !shouldKeepChromeVisible else { return }
                withAnimation(.easeInOut(duration: 0.22)) {
                    chromeVisible = false
                }
            } catch {
                // Cancelled on user interaction or stage dismissal
            }
        }
        .task(id: controller.micErrorMessage) {
            guard controller.micErrorMessage != nil else { return }
            try? await Task.sleep(for: .seconds(3.0))
            guard !Task.isCancelled else { return }
            controller.clearMicError()
        }
        .task {
            await controller.join()
            #if DEBUG && targetEnvironment(simulator)
            if ProcessInfo.processInfo.arguments.contains("-livekitAnnotationsDemo") {
                let emitDemo = {
                    let now = DirectMediaSessionController.currentTimeMs()
                    for packet in DirectMediaOverlayState.demoPackets(nowMs: now) {
                        controller.handleIncomingDataPacket(packet.data, topic: packet.topic, nowMs: now)
                    }
                }
                emitDemo()
                // Periodically refresh demo overlay packets so simulator UI snapshot captures both
                // deduplicated author corner badges (before 2.5s auto-fade) and laser pointer pulse.
                for _ in 0..<4 {
                    try? await Task.sleep(for: .milliseconds(900))
                    guard !Task.isCancelled, !isLeaving else { break }
                    emitDemo()
                }
            }
            #endif
        }
        .onDisappear {
            updateIdleTimer(active: false)
            if !isLeaving {
                isLeaving = true
                Task { await controller.leave() }
            }
        }
    }

    @ViewBuilder
    private func stageContent(
        logicalSize: CGSize,
        leadingInset: CGFloat,
        trailingInset: CGFloat,
        topInset: CGFloat,
        bottomInset: CGFloat
    ) -> some View {
        // Use full logicalSize for bounded pan math so 90° landscape can reach every edge without clipping.
        let canvasSize = logicalSize

        ZStack {
            // 1. Primary Video Canvas (Pinch 1.0x–3.0x + Bounded Single-Finger Drag + Double-Tap Zoom + Single-Tap HUD Toggle)
            primaryVideoLayer(canvasSize: canvasSize)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .clipped()

            // 2. Top Status & Zoom HUD
            if effectiveChromeVisible {
                VStack(spacing: 0) {
                    topOverlayBar
                        .padding(.top, topInset)
                        .padding(.leading, leadingInset)
                        .padding(.trailing, trailingInset)
                    Spacer()
                }
                .transition(.opacity)
            }

            // 3. Picture-in-Picture (PiP) secondary video card (tappable to swap)
            if let pipFeed = controller.secondaryPipFeed {
                VStack {
                    Spacer()
                    HStack {
                        Spacer()
                        pipCard(feed: pipFeed)
                    }
                    .padding(.leading, leadingInset)
                    .padding(.trailing, trailingInset)
                    .padding(.bottom, effectiveChromeVisible
                        ? (controller.transform.isLandscape90 ? (bottomInset + 6) : (bottomInset + 108))
                        : bottomInset)
                }
            }

            // 4. End / Takeover / Mic Error Notice Toast
            if let noticeText = controller.endNoticeMessage ?? controller.micErrorMessage {
                VStack {
                    Spacer()
                    Text(noticeText)
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 16)
                        .padding(.vertical, 10)
                        .background(Color.black.opacity(0.82), in: Capsule())
                        .overlay(Capsule().strokeBorder(Color.white.opacity(0.18), lineWidth: 0.75))
                        .padding(.bottom, bottomInset + 96)
                        .accessibilityIdentifier("directMediaNoticeToast")
                }
                .allowsHitTesting(false)
                .transition(.opacity)
            }

            // 5. Bottom Floating High-Contrast Control Capsule
            if effectiveChromeVisible {
                VStack {
                    Spacer()
                    controlCapsule
                        .padding(.leading, leadingInset)
                        .padding(.trailing, trailingInset)
                        .padding(.bottom, bottomInset)
                }
                .transition(.opacity)
            }
        }
        .animation(.easeInOut(duration: 0.2), value: effectiveChromeVisible)
    }

    @ViewBuilder
    private func primaryVideoLayer(canvasSize: CGSize) -> some View {
        ZStack {
            if let primary = controller.effectivePrimaryFeed {
                videoSurface(feed: primary, isPip: false)
                    .scaleEffect(controller.transform.scale)
                    .offset(controller.transform.offset)
                    .contentShape(Rectangle())
                    .highPriorityGesture(
                        TapGesture(count: 2)
                            .onEnded {
                                withAnimation(.spring(response: 0.28, dampingFraction: 0.85)) {
                                    controller.transform.toggleDoubleTapZoom(contentSize: canvasSize)
                                    pinchBaseScale = controller.transform.scale
                                    dragBaseOffset = controller.transform.offset
                                }
                                bumpChromeTimer()
                            }
                            .exclusively(
                                before: TapGesture(count: 1)
                                    .onEnded {
                                        guard !shouldKeepChromeVisible else { return }
                                        withAnimation(.easeInOut(duration: 0.2)) {
                                            chromeVisible.toggle()
                                        }
                                        if chromeVisible {
                                            chromeAutoHideToken += 1
                                        }
                                    }
                            )
                    )
                    .gesture(
                        MagnificationGesture()
                            .onChanged { value in
                                controller.transform.applyPinch(
                                    baseScale: pinchBaseScale,
                                    magnification: value,
                                    contentSize: canvasSize
                                )
                            }
                            .onEnded { _ in
                                pinchBaseScale = controller.transform.scale
                                dragBaseOffset = controller.transform.offset
                                bumpChromeTimer()
                            }
                            .simultaneously(
                                with: DragGesture(minimumDistance: 6)
                                    .onChanged { value in
                                        controller.transform.applyDrag(
                                            baseOffset: dragBaseOffset,
                                            translation: value.translation,
                                            contentSize: canvasSize
                                        )
                                    }
                                    .onEnded { _ in
                                        dragBaseOffset = controller.transform.offset
                                    }
                            )
                    )
                    .accessibilityIdentifier("directMediaPrimaryCanvas")
            } else {
                waitingPlaceholder
            }
        }
    }

    private var topOverlayBar: some View {
        HStack(spacing: 10) {
            HStack(spacing: 8) {
                Circle()
                    .fill(statusDotColor)
                    .frame(width: 8, height: 8)
                VStack(alignment: .leading, spacing: 1) {
                    Text(controller.remoteTracks.remoteParticipantName ?? peerName)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.white)
                        .lineLimit(1)
                    Text(statusSubtitle)
                        .font(.caption2)
                        .foregroundStyle(Color.white.opacity(0.74))
                        .lineLimit(1)
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(Self.capsuleSurface, in: Capsule())
            .overlay(Capsule().strokeBorder(Color.white.opacity(0.14), lineWidth: 0.75))

            Spacer(minLength: 8)

            if controller.transform.isZoomed {
                HStack(spacing: 6) {
                    Text(controller.transform.formattedScaleBadge)
                        .font(.caption.weight(.bold).monospacedDigit())
                        .foregroundStyle(.white)
                        .accessibilityIdentifier("directMediaZoomBadge")
                    Button {
                        withAnimation(.spring(response: 0.26, dampingFraction: 0.85)) {
                            controller.transform.resetZoom()
                            pinchBaseScale = 1.0
                            dragBaseOffset = .zero
                        }
                    } label: {
                        Text("还原 1.0x")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(Color(red: 147/255, green: 197/255, blue: 253/255))
                            .frame(minWidth: 44, minHeight: 33)
                            .contentShape(Rectangle().inset(by: -6))
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("directMediaZoomResetButton")
                }
                .padding(.horizontal, 12)
                .frame(height: 33)
                .background(Self.capsuleSurface, in: Capsule())
                .overlay(Capsule().strokeBorder(Color.white.opacity(0.18), lineWidth: 0.75))
            }
        }
    }

    private func pipCard(feed: DirectMediaFeedKind) -> some View {
        let width: CGFloat = controller.transform.isLandscape90 ? 124 : 102
        let height: CGFloat = controller.transform.isLandscape90 ? 80 : 138
        return Button {
            bumpChromeTimer()
            withAnimation(.easeInOut(duration: 0.2)) {
                controller.swapPrimaryAndPip()
                pinchBaseScale = 1.0
                dragBaseOffset = .zero
            }
        } label: {
            videoSurface(feed: feed, isPip: true)
                .frame(width: width, height: height)
                .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 14, style: .continuous)
                        .strokeBorder(Color.white.opacity(0.28), lineWidth: 1.2)
                )
                .shadow(color: Color.black.opacity(0.45), radius: 12, y: 4)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("切换主画面与画中画")
        .accessibilityIdentifier("directMediaPipCard")
    }

    private var controlCapsule: some View {
        HStack(spacing: controller.transform.isLandscape90 ? 18 : 14) {
            controlButton(
                symbol: controller.isMuted ? "mic.slash.fill" : "mic.fill",
                label: controller.isMuted ? "开麦" : "静音",
                isActive: !controller.isMuted,
                activeTint: Color.white.opacity(0.18),
                inactiveTint: Color(red: 229/255, green: 72/255, blue: 77/255).opacity(0.28),
                foreground: controller.isMuted ? Color(red: 252/255, green: 165/255, blue: 165/255) : .white,
                id: "directMediaMuteButton"
            ) {
                bumpChromeTimer()
                Task { await controller.toggleMute() }
            }

            controlButton(
                symbol: controller.audioRoute.symbolName,
                label: controller.audioRoute.label,
                isActive: controller.speakerPreferred || controller.audioRoute == .bluetooth,
                activeTint: Color.white.opacity(0.18),
                inactiveTint: Color.white.opacity(0.08),
                foreground: .white,
                id: "directMediaSpeakerButton"
            ) {
                bumpChromeTimer()
                Task { await controller.toggleSpeaker() }
            }

            controlButton(
                symbol: controller.transform.isLandscape90 ? "rectangle.portrait.rotate" : "rectangle.landscape.rotate",
                label: controller.transform.isLandscape90 ? "竖屏" : "横屏",
                isActive: controller.transform.isLandscape90,
                activeTint: Color.wao.opacity(0.85),
                inactiveTint: Color.white.opacity(0.12),
                foreground: .white,
                id: "directMediaLandscapeButton"
            ) {
                bumpChromeTimer()
                withAnimation(.easeInOut(duration: 0.24)) {
                    controller.toggleLandscape90()
                    pinchBaseScale = 1.0
                    dragBaseOffset = .zero
                }
            }

            Button {
                guard !isLeaving else { return }
                isLeaving = true
                updateIdleTimer(active: false)
                Task {
                    await controller.leave()
                    onDismiss()
                }
            } label: {
                VStack(spacing: 4) {
                    Image(systemName: "phone.down.fill")
                        .font(.system(size: 18, weight: .semibold))
                        .foregroundStyle(.white)
                        .frame(width: 48, height: 48)
                        .background(Self.hangupRed, in: Circle())
                    Text("挂断")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(Color.white.opacity(0.90))
                }
            }
            .buttonStyle(.plain)
            .accessibilityLabel("挂断通话")
            .accessibilityIdentifier("directMediaHangupButton")
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 12)
        .background(Self.capsuleSurface, in: Capsule())
        .overlay(Capsule().strokeBorder(Color.white.opacity(0.16), lineWidth: 1))
        .shadow(color: Color.black.opacity(0.45), radius: 16, y: 6)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("directMediaControlCapsule")
    }

    private func controlButton(
        symbol: String,
        label: String,
        isActive: Bool,
        activeTint: Color,
        inactiveTint: Color,
        foreground: Color,
        id: String,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            VStack(spacing: 4) {
                Image(systemName: symbol)
                    .font(.system(size: 18, weight: .semibold))
                    .foregroundStyle(foreground)
                    .frame(width: 48, height: 48)
                    .background(isActive ? activeTint : inactiveTint, in: Circle())
                Text(label)
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(Color.white.opacity(0.88))
                    .lineLimit(1)
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityIdentifier(id)
    }

    @ViewBuilder
    private func videoSurface(feed: DirectMediaFeedKind, isPip: Bool) -> some View {
        #if canImport(LiveKit)
        DirectMediaVideoSurface(
            feed: feed,
            isPip: isPip,
            peerName: peerName,
            overlayState: isPip ? nil : controller.overlayState,
            overlayNowMs: controller.overlayClockMs,
            liveKitClient: controller.liveKitClient
        )
        #else
        DirectMediaVideoSurface(
            feed: feed,
            isPip: isPip,
            peerName: peerName,
            overlayState: isPip ? nil : controller.overlayState,
            overlayNowMs: controller.overlayClockMs
        )
        #endif
    }

    private var waitingPlaceholder: some View {
        VStack(spacing: 14) {
            if case .failed(let message) = controller.phase {
                Image(systemName: "wifi.exclamationmark")
                    .font(.system(size: 32))
                    .foregroundStyle(Color(red: 252/255, green: 165/255, blue: 165/255))
                Text("连接中断")
                    .font(.headline)
                    .foregroundStyle(.white)
                Text(message)
                    .font(.caption)
                    .foregroundStyle(Color.white.opacity(0.72))
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 32)
                Button("重新连接") {
                    Task { await controller.join() }
                }
                .font(.footnote.weight(.semibold))
                .foregroundStyle(.white)
                .padding(.horizontal, 18)
                .padding(.vertical, 9)
                .background(Color.wao, in: Capsule())
            } else {
                ProgressView()
                    .tint(.white)
                Text(controller.phase == .connecting ? "正在接入 LiveKit 房间..." : "等待对方共享画面")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(Color.white.opacity(0.86))
                Text("已连接双向语音，可双指缩放或切换横屏")
                    .font(.caption)
                    .foregroundStyle(Color.white.opacity(0.6))
            }
        }
    }

    private var statusDotColor: Color {
        switch controller.phase {
        case .connected:
            return Color(red: 74/255, green: 222/255, blue: 128/255)
        case .connecting, .reconnecting:
            return Color(red: 251/255, green: 191/255, blue: 36/255)
        case .failed:
            return Self.hangupRed
        case .idle, .disconnected:
            return Color.white.opacity(0.45)
        }
    }

    private var statusSubtitle: String {
        switch controller.phase {
        case .connected:
            let feedLabel = controller.effectivePrimaryFeed == .screen ? "共享屏幕中" : (controller.effectivePrimaryFeed == .camera ? "视频画面" : "语音已接通")
            return "\(feedLabel) · \(controller.audioRoute.label)"
        case .connecting:
            return "正在连接 LiveKit..."
        case .reconnecting:
            return "网络波动，重连中..."
        case .failed:
            return "连接失败"
        case .idle, .disconnected:
            return "未连接"
        }
    }
}
