import SwiftUI
import WebRTC
import AVFAudio

private struct VideoSurface: UIViewRepresentable {
    let track: RTCVideoTrack
    final class Renderer: RTCMTLVideoView {
        var track: RTCVideoTrack?
    }
    func makeUIView(context: Context) -> Renderer {
        let view = Renderer(frame: .zero)
        view.videoContentMode = .scaleAspectFit
        return view
    }
    func updateUIView(_ view: Renderer, context: Context) {
        guard view.track !== track else { return }
        view.track?.remove(view)
        view.track = track
        track.add(view)
    }
    static func dismantleUIView(_ view: Renderer, coordinator: ()) {
        view.track?.remove(view)
        view.track = nil
    }
}

struct CallView: View {
    let request: CallRequest
    @EnvironmentObject private var space: Workspace
    @Environment(\.scenePhase) private var phase
    @StateObject private var call = RoomCall()

    private func hangUp() {
        call.stop()
        if space.call?.id == request.id { space.call = nil }
    }

    var body: some View {
        // Keep the session task on a stable parent when switching presentation.
        VStack(spacing: 0) {
            if request.minimized { compactBar }
            else { fullCall }
        }
        .task { await call.run(request, api: space.api, finished: hangUp) }
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.routeChangeNotification)) { _ in
            call.updateRoute()
        }
        .onChange(of: request.muted) { call.setMuted(request.muted) }
        .onDisappear { call.stop() }
        .onChange(of: phase) {
            guard phase == .background else { return }
            if space.call?.id == request.id, space.call?.keepAudioOnBackground(connected: call.connected) == true {
                call.pauseVideo()
            } else { hangUp() }
        }
    }

    private var compactBar: some View {
        HStack(spacing: 8) {
            Button { space.call?.minimized = false } label: {
                HStack {
                    Image(systemName: "phone.fill")
                    Text(request.chat.name).lineLimit(1)
                    if call.problem != nil { Text("通话中断") }
                    else if let start = call.connectedAt { Text(start, style: .timer).monospacedDigit().fixedSize() }
                    else { Text(call.status).lineLimit(1) }
                }.font(.subheadline).frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
            }.accessibilityLabel("返回通话")
            if call.problem == nil {
                Button { space.call?.muted.toggle() } label: {
                    Image(systemName: request.muted ? "mic.slash.fill" : "mic.fill").frame(width: 44, height: 44)
                }.accessibilityLabel(request.muted ? "取消静音" : "静音")
            }
            Button(action: hangUp) {
                Image(systemName: "phone.down.fill").frame(width: 44, height: 44).foregroundStyle(.red)
            }.accessibilityLabel("挂断")
        }
        .padding(.horizontal, 12).frame(height: 52).background(.regularMaterial)
    }

    private var fullCall: some View {
        VStack(spacing: 12) {
            HStack {
                Button {
                    call.pauseVideo()
                    space.call?.minimized = true
                } label: {
                    Image(systemName: "arrow.down.right.and.arrow.up.left").frame(width: 44, height: 44)
                }.foregroundStyle(.white).accessibilityLabel("收起通话").disabled(call.problem != nil || (request.video && call.local == nil))
                Text(request.chat.name).font(.title2.bold()).lineLimit(1).frame(maxWidth: .infinity)
                Color.clear.frame(width: 44, height: 44)
            }
            HStack {
                Text(call.problem ?? call.status)
                if call.problem == nil, let start = call.connectedAt {
                    Text(start, style: .timer).monospacedDigit().fixedSize()
                }
            }.foregroundStyle(.secondary)
            GeometryReader { area in
                let columns = call.peers.count > 2 ? 2 : 1
                let rows = max(1, (call.peers.count + columns - 1) / columns)
                ZStack(alignment: .topTrailing) {
                    if call.peers.isEmpty || call.problem != nil {
                        Image(systemName: request.video ? "video.fill" : "phone.fill")
                            .font(.largeTitle).foregroundStyle(.secondary)
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                    } else {
                        LazyVGrid(columns: Array(repeating: GridItem(.flexible()), count: columns)) {
                            ForEach(call.peers, id: \.endpoint) { peer in
                                let name = space.inbox.people.first {
                                    $0.roomId == request.chat.id && $0.memberId == peer.memberId
                                }?.name ?? "成员"
                                ZStack {
                                    if let video = call.remote[peer.endpoint], peer.video {
                                        VideoSurface(track: video)
                                    } else { Avatar(name: name, size: 68) }
                                    VStack {
                                        Spacer()
                                        Text(name).lineLimit(1).font(.subheadline).padding(6)
                                            .background(.thinMaterial, in: Capsule())
                                    }
                                }.frame(height: max(64, area.size.height / CGFloat(rows) - 8)).clipped()
                            }
                        }
                    }
                    if let track = call.local, !call.cameraOff {
                        VideoSurface(track: track).scaleEffect(x: call.frontCamera ? -1 : 1, y: 1)
                            .frame(width: 108, height: 144).background(.black)
                            .clipShape(RoundedRectangle(cornerRadius: 14))
                    }
                }
            }
            if call.connectedAt != nil, call.problem == nil {
                Toggle("本次通话切到后台时继续语音", isOn: Binding(
                    get: { request.backgroundAudio }, set: { space.call?.backgroundAudio = $0 }
                )).font(.footnote)
            }
            if let error = call.controlError, call.problem == nil {
                Text(error).font(.footnote).foregroundStyle(.secondary)
            }
            HStack(spacing: 26) {
                if call.problem == nil {
                    control(call.speaker ? "关闭免提" : "免提", call.speaker ? "speaker.wave.3.fill" : "speaker.fill",
                            action: call.toggleSpeaker)
                    if request.video {
                        control("翻转镜头", "camera.rotate.fill", action: call.flipCamera)
                            .disabled(call.local == nil || call.cameraOff || call.changingCamera)
                    }
                } else {
                    control(request.video && call.cameraOff ? "语音重试" : "重试", "arrow.clockwise") {
                        space.call = request.retry(cameraOff: call.cameraOff)
                    }
                }
            }
            HStack(spacing: 26) {
                if call.problem == nil {
                    control(request.muted ? "取消静音" : "静音", request.muted ? "mic.slash.fill" : "mic.fill",
                            action: { space.call?.muted.toggle() })
                }
                control(call.problem == nil ? "挂断" : "关闭", "phone.down.fill", color: .red, action: hangUp)
                if request.video && call.problem == nil {
                    control(call.cameraOff ? "打开视频" : "关闭视频",
                            call.cameraOff ? "video.slash.fill" : "video.fill", action: call.toggleCamera)
                        .disabled(call.local == nil || call.changingCamera)
                }
            }
        }
        .padding().frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.black.ignoresSafeArea())
        .environment(\.colorScheme, .dark)
    }

    private func control(_ label: String, _ icon: String, color: Color = .white.opacity(0.18),
                         action: @escaping () -> Void) -> some View {
        Button(action: action) {
            VStack {
                Image(systemName: icon).font(.title2).frame(width: 58, height: 58).background(color, in: Circle())
                Text(label).font(.caption)
            }
        }.foregroundStyle(.white)
    }
}

struct IncomingCall: View {
    @EnvironmentObject private var space: Workspace
    @State private var ignored: Set<String> = []
    private var ring: CallRing? {
        guard space.inboxError == nil, space.call == nil else { return nil }
        return space.inbox.calls?.first { ring in
            !ignored.contains(ring.roomId) && space.inbox.rooms.contains { $0.id == ring.roomId && !$0.muted }
        }
    }
    var body: some View {
        Group {
            if let ring, let chat = space.inbox.destination(ring.roomId, me: space.me) {
                HStack {
                    VStack(alignment: .leading) {
                        Text(chat.name).font(.headline).lineLimit(1)
                        Text(ring.video ? "视频通话邀请" : "语音通话邀请").font(.caption).foregroundStyle(.secondary)
                    }
                    Spacer()
                    Button("忽略") { ignored.insert(chat.id) }.foregroundStyle(.secondary)
                    if ring.video {
                        Button {
                            space.call = CallRequest(chat: chat, video: false)
                        } label: {
                            Image(systemName: "phone.fill").frame(width: 44, height: 44)
                        }.accessibilityLabel("仅用语音接听")
                    }
                    Button(ring.video ? "视频接听" : "接听") {
                        space.call = CallRequest(chat: chat, video: ring.video)
                    }.buttonStyle(.borderedProminent).tint(.green)
                }.padding().background(.regularMaterial, in: RoundedRectangle(cornerRadius: 18))
                    .padding(.horizontal).sensoryFeedback(.impact, trigger: ring.roomId)
            }
        }.onChange(of: space.inbox.calls) {
            ignored.formIntersection((space.inbox.calls ?? []).map(\.roomId))
        }
    }
}

// Presented sheets cover the main bar. Keep the microphone and hang-up controls
// available without closing a draft or creating another WebRTC session.
struct SheetCallBar: View {
    @EnvironmentObject private var space: Workspace

    var body: some View {
        if let call = space.call, call.minimized {
            HStack {
                Image(systemName: "phone.fill")
                Text(call.chat.name).lineLimit(1)
                Spacer()
                Button { space.call?.muted.toggle() } label: {
                    Image(systemName: call.muted ? "mic.slash.fill" : "mic.fill").frame(width: 44, height: 44)
                }.accessibilityLabel(call.muted ? "取消静音" : "静音")
                Button { space.call = nil } label: {
                    Image(systemName: "phone.down.fill").frame(width: 44, height: 44).foregroundStyle(.red)
                }.accessibilityLabel("挂断")
            }.padding(.horizontal).background(.regularMaterial)
        }
    }
}
