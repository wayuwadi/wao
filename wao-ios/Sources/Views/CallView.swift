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
    @State private var attempt = UUID()
    var body: some View {
        CallSession(request: request) { attempt = UUID() }.id(attempt)
    }
}

private struct CallSession: View {
    let request: CallRequest
    let retry: () -> Void
    @EnvironmentObject private var space: Workspace
    @Environment(\.scenePhase) private var phase
    @StateObject private var call = RoomCall()

    private func hangUp() {
        call.stop()
        space.call = nil
    }

    var body: some View {
        VStack(spacing: 16) {
            Text(request.chat.name).font(.title2.bold()).lineLimit(2)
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
                    control("重试", "arrow.clockwise", action: retry)
                }
            }
            HStack(spacing: 26) {
                if call.problem == nil {
                    control(call.muted ? "取消静音" : "静音", call.muted ? "mic.slash.fill" : "mic.fill",
                            action: call.toggleMic)
                }
                control(call.problem == nil ? "挂断" : "关闭", "phone.down.fill", color: .red, action: hangUp)
                if request.video && call.problem == nil {
                    control(call.cameraOff ? "打开视频" : "关闭视频",
                            call.cameraOff ? "video.slash.fill" : "video.fill", action: call.toggleCamera)
                        .disabled(call.local == nil || call.changingCamera)
                }
            }
        }.padding().preferredColorScheme(.dark)
        .task { await call.run(request, api: space.api, finished: hangUp) }
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.routeChangeNotification)) { _ in
            call.updateRoute()
        }
        .onDisappear { call.stop() }
        .onChange(of: phase) { if phase == .background { hangUp() } }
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
