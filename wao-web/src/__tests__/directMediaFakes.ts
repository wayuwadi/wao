/**
 * 双人私聊伴随媒体单测用的轻量 WebRTC 假实现：
 * 模拟 transceiver / mid 分配、隐式 setLocalDescription、polite 端回滚、
 * 远端 m-line 关联本地 addTrack 收发器、ontrack 触发与 negotiationneeded 时机。
 */
import type { DirectMediaScreenFrame } from '@/types/directMedia'

let seq = 0
const nextId = (prefix: string) => `${prefix}-${++seq}`

export class FakeTrack {
  id: string
  kind: 'audio' | 'video'
  label: string
  readyState: 'live' | 'ended' = 'live'
  enabled = true
  contentHint = ''
  onended: (() => void) | null = null
  deviceId: string
  stopCount = 0
  constructor(kind: 'audio' | 'video', options: { label?: string; deviceId?: string } = {}) {
    this.id = nextId(`track-${kind}`)
    this.kind = kind
    this.label = options.label ?? ''
    this.deviceId = options.deviceId ?? ''
  }
  stop() {
    this.readyState = 'ended'
    this.stopCount += 1
  }
  getSettings() {
    return { deviceId: this.deviceId }
  }
  end() {
    this.readyState = 'ended'
    this.onended?.()
  }
}

export class FakeStream {
  id: string
  private tracks: FakeTrack[]
  constructor(tracks: FakeTrack[] = [], id?: string) {
    this.id = id ?? nextId('stream')
    this.tracks = [...tracks]
  }
  getTracks() {
    return [...this.tracks]
  }
  getVideoTracks() {
    return this.tracks.filter((track) => track.kind === 'video')
  }
  getAudioTracks() {
    return this.tracks.filter((track) => track.kind === 'audio')
  }
  addTrack(track: FakeTrack) {
    this.tracks.push(track)
  }
}

export class FakeSender {
  track: FakeTrack | null
  replaceCount = 0
  params: { encodings: Array<Record<string, unknown>>; degradationPreference?: string } = { encodings: [{}] }
  constructor(track: FakeTrack | null) {
    this.track = track
  }
  async replaceTrack(track: FakeTrack | null) {
    this.track = track
    this.replaceCount += 1
  }
  getParameters() {
    return JSON.parse(JSON.stringify(this.params))
  }
  async setParameters(params: FakeSender['params']) {
    this.params = params
  }
}

interface FakeTransceiver {
  mid: string | null
  kind: 'audio' | 'video'
  sender: FakeSender
  receiver: { track: FakeTrack }
  sendActive: boolean
  createdByAddTrack: boolean
  everSent: boolean
  remoteSending: boolean
  streamIds: string[]
  midFromPendingOffer: boolean
}

interface Section {
  mid: string
  kind: 'audio' | 'video'
  sending: boolean
  streamIds: string[]
}

export interface FakeDescription {
  type: 'offer' | 'answer'
  sdp: string
}

export class FakePeerConnection {
  static instances: FakePeerConnection[] = []
  config: RTCConfiguration
  signalingState: RTCSignalingState = 'stable'
  connectionState: RTCPeerConnectionState = 'new'
  iceConnectionState: RTCIceConnectionState = 'new'
  localDescription: FakeDescription | null = null
  remoteDescription: FakeDescription | null = null
  transceivers: FakeTransceiver[] = []
  candidates: unknown[] = []
  closed = false
  iceRestarts = 0
  statsEntries: Array<Record<string, unknown>> = []
  onnegotiationneeded: (() => void) | null = null
  onicecandidate: ((event: { candidate: { toJSON(): Record<string, unknown> } | null }) => void) | null = null
  ontrack: ((event: { track: FakeTrack; streams: FakeStream[]; transceiver: FakeTransceiver }) => void) | null = null
  onconnectionstatechange: (() => void) | null = null
  oniceconnectionstatechange: (() => void) | null = null
  private negotiationQueued = false
  private midSeq = 0
  private readonly tag = nextId('pc')

  constructor(config: RTCConfiguration = {}) {
    this.config = config
    FakePeerConnection.instances.push(this)
  }

  addTrack(track: FakeTrack, stream: FakeStream) {
    let transceiver = this.transceivers.find(
      (item) => item.kind === track.kind && !item.everSent && !item.sender.track && !item.sendActive,
    )
    if (!transceiver) {
      transceiver = this.createTransceiver(track.kind, null, true)
    }
    transceiver.sender.track = track
    transceiver.sendActive = true
    transceiver.everSent = true
    transceiver.streamIds = [stream.id]
    this.queueNegotiation()
    return transceiver.sender
  }

  removeTrack(sender: FakeSender) {
    const transceiver = this.transceivers.find((item) => item.sender === sender)
    if (!transceiver) return
    transceiver.sender.track = null
    transceiver.sendActive = false
    this.queueNegotiation()
  }

  getTransceivers() {
    return this.transceivers
  }

  getSenders() {
    return this.transceivers.map((item) => item.sender)
  }

  async createOffer(options: { iceRestart?: boolean } = {}): Promise<FakeDescription> {
    if (options.iceRestart) this.iceRestarts += 1
    this.assignMids()
    return { type: 'offer', sdp: this.serialize(this.transceivers.filter((item) => item.mid), options.iceRestart) }
  }

  async setLocalDescription(description?: FakeDescription) {
    await Promise.resolve()
    if (this.closed) throw new Error('closed')
    const type = description?.type ?? (this.signalingState === 'have-remote-offer' ? 'answer' : 'offer')
    if (type === 'offer') {
      if (this.signalingState !== 'stable' && this.signalingState !== 'have-local-offer') {
        throw Object.assign(new Error('bad state'), { name: 'InvalidStateError' })
      }
      this.assignMids()
      this.localDescription = description ?? { type, sdp: this.serialize(this.transceivers.filter((item) => item.mid)) }
      this.signalingState = 'have-local-offer'
    } else {
      if (this.signalingState !== 'have-remote-offer') {
        throw Object.assign(new Error('bad state'), { name: 'InvalidStateError' })
      }
      const remote = this.parse(this.remoteDescription?.sdp)
      const sections = remote
        .map((section) => this.transceivers.find((item) => item.mid === section.mid))
        .filter((item): item is FakeTransceiver => !!item)
      this.localDescription = { type, sdp: this.serialize(sections) }
      this.signalingState = 'stable'
      this.afterStable()
    }
    setTimeout(() =>
      this.onicecandidate?.({
        candidate: { toJSON: () => ({ candidate: `candidate:${this.tag} 1 udp 2122260223 10.0.0.1 9 typ host`, sdpMid: '0' }) },
      }),
    )
  }

  async setRemoteDescription(description: FakeDescription) {
    await Promise.resolve()
    if (this.closed) throw new Error('closed')
    const sections = this.parse(description.sdp)
    if (description.type === 'offer') {
      if (this.signalingState === 'have-local-offer') this.rollback()
      if (this.signalingState !== 'stable') {
        throw Object.assign(new Error('bad state'), { name: 'InvalidStateError' })
      }
      this.remoteDescription = description
      for (const section of sections) this.applySection(section, true)
      this.signalingState = 'have-remote-offer'
    } else {
      if (this.signalingState !== 'have-local-offer') {
        throw Object.assign(new Error('answer in wrong state'), { name: 'InvalidStateError' })
      }
      this.remoteDescription = description
      for (const section of sections) this.applySection(section, false)
      for (const transceiver of this.transceivers) transceiver.midFromPendingOffer = false
      this.signalingState = 'stable'
      this.afterStable()
    }
  }

  async addIceCandidate(candidate: unknown) {
    await Promise.resolve()
    if (!this.remoteDescription) throw Object.assign(new Error('no remote description'), { name: 'InvalidStateError' })
    this.candidates.push(candidate)
  }

  async getStats() {
    return new Map(this.statsEntries.map((entry, index) => [String(index), entry]))
  }

  restartIce() {
    this.iceRestarts += 1
  }

  close() {
    this.closed = true
    this.signalingState = 'closed'
  }

  setConnection(state: RTCPeerConnectionState, ice: RTCIceConnectionState = state as RTCIceConnectionState) {
    this.connectionState = state
    this.iceConnectionState = ice
    this.onconnectionstatechange?.()
  }

  private createTransceiver(kind: 'audio' | 'video', mid: string | null, byAddTrack: boolean) {
    const transceiver: FakeTransceiver = {
      mid,
      kind,
      sender: new FakeSender(null),
      receiver: { track: new FakeTrack(kind) },
      sendActive: false,
      createdByAddTrack: byAddTrack,
      everSent: false,
      remoteSending: false,
      streamIds: [],
      midFromPendingOffer: false,
    }
    this.transceivers.push(transceiver)
    return transceiver
  }

  private assignMids() {
    for (const transceiver of this.transceivers) {
      if (transceiver.mid) continue
      transceiver.mid = `${this.tag}:${this.midSeq++}`
      transceiver.midFromPendingOffer = true
    }
  }

  private rollback() {
    for (const transceiver of this.transceivers) {
      if (transceiver.midFromPendingOffer) transceiver.mid = null
      transceiver.midFromPendingOffer = false
    }
    this.localDescription = null
    this.signalingState = 'stable'
  }

  private applySection(section: Section, isOffer: boolean) {
    let transceiver = this.transceivers.find((item) => item.mid === section.mid)
    if (!transceiver && isOffer) {
      transceiver = this.transceivers.find(
        (item) => item.mid === null && item.kind === section.kind && item.createdByAddTrack,
      )
      if (transceiver) transceiver.mid = section.mid
      else transceiver = this.createTransceiver(section.kind, section.mid, false)
    }
    if (!transceiver) return
    if (section.sending && !transceiver.remoteSending) {
      transceiver.remoteSending = true
      transceiver.receiver.track = new FakeTrack(section.kind)
      const streams = section.streamIds.map((id) => new FakeStream([transceiver!.receiver.track], id))
      this.ontrack?.({ track: transceiver.receiver.track, streams, transceiver })
    } else if (!section.sending && transceiver.remoteSending) {
      transceiver.remoteSending = false
    }
  }

  private serialize(transceivers: FakeTransceiver[], iceRestart = false) {
    const sections: Section[] = transceivers.map((item) => ({
      mid: item.mid!,
      kind: item.kind,
      sending: item.sendActive,
      streamIds: item.sendActive ? item.streamIds : [],
    }))
    return JSON.stringify({ sections, iceRestart })
  }

  private parse(sdp?: string): Section[] {
    if (!sdp) return []
    try {
      return (JSON.parse(sdp) as { sections: Section[] }).sections ?? []
    } catch {
      return []
    }
  }

  private needsNegotiation() {
    const local = this.parse(this.localDescription?.sdp)
    const remote = this.parse(this.remoteDescription?.sdp)
    const offered = this.localDescription?.type === 'offer' ? local : remote
    return this.transceivers.some((item) => {
      if (!item.mid) return item.sendActive
      const inLocal = local.find((section) => section.mid === item.mid)
      if (!inLocal && offered.every((section) => section.mid !== item.mid)) return item.sendActive
      return (inLocal?.sending ?? false) !== item.sendActive
    })
  }

  private queueNegotiation() {
    if (this.negotiationQueued) return
    this.negotiationQueued = true
    queueMicrotask(() => {
      this.negotiationQueued = false
      if (this.closed || this.signalingState !== 'stable') return
      this.onnegotiationneeded?.()
    })
  }

  private afterStable() {
    if (this.needsNegotiation()) this.queueNegotiation()
  }
}

/** 等待若干轮宏任务，让异步信令链路自然收敛。 */
export async function settle(rounds = 30) {
  for (let i = 0; i < rounds; i += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

export function jpegFrame(captureId: string, ts: number, width = 2880, height = 1800): DirectMediaScreenFrame {
  return { captureId, width, height, mime: 'image/jpeg', dataBase64: 'AAAA', ts }
}
