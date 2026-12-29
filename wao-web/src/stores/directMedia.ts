/**
 * 双人私聊伴随摄像头与共享屏幕的跨页共享状态（单活跃房）。
 *
 * - 绑定 SSE `direct-media`：state / signal / takeover；
 * - 10 秒心跳保活，切离私聊页后由全局悬浮小窗继续展示并可一键停止；
 * - 关窗（pagehide / beforeunload keepalive）、退出登录、切换账号、收到接管、Mac 休眠锁屏
 *   均立即停止全部轨道、释放 AudioContext、清理定时器并关闭 RTCPeerConnection。
 * - 隐私护栏：只有本人显式点击才会采集；对方的开启只更新顶栏提示，绝不自动拉起任何设备。
 */
import { defineStore } from 'pinia'
import { computed, markRaw, onScopeDispose, ref, shallowRef, watch } from 'vue'
import {
  isScreenShareConflict,
  readDirectMediaState,
  reportDirectMediaPresence,
  sendDirectMediaOfflineKeepalive,
  sendDirectMediaSignal,
  subscribeDirectMediaEvents,
  type DirectMediaEvent,
  type DirectMediaParticipant,
  type DirectMediaPresenceRequest,
  type DirectMediaSignalKind,
  type DirectMediaState,
} from '@/api/directMedia'
import { isNativeChatProtocol } from '@/api/conversationEvents'
import { confirmDialog } from '@/composables/confirmAction'
import { toast } from '@/composables/toast'
import {
  canOpenPrivacySettings,
  detectNativeScreenCapture,
  listNativeScreenSources,
  listenSystemStop,
  openPrivacySettings,
  startNativeScreenCapture,
  type NativeScreenCapture,
} from '@/services/directMediaBridge'
import type {
  DirectMediaConnectionStatus,
  DirectMediaPrivacyKind,
  DirectMediaQuality,
  DirectMediaReaction,
  DirectMediaScreenSource,
  DirectMediaSystemStopReason,
  DirectMediaTrackKind,
} from '@/types/directMedia'
import {
  acquireCameraTrack,
  acquireDisplayTrack,
  acquireMicrophoneTrack,
  classifyMediaError,
  DirectMediaEngine,
  isReaction,
  listMediaDevices,
  supportsSpeakerSelection,
  VoiceActivityMonitor,
  type EngineSignalKind,
  type MediaDeviceInventory,
  type MediaFailureKind,
} from '@/utils/directMediaEngine'
import { useSessionStore } from './session'

export const DIRECT_MEDIA_HEARTBEAT_MS = 10_000
export const DIRECT_MEDIA_POLL_MS = 5_000
export const REACTION_LIFETIME_MS = 1_600
export const MUTED_HINT_MS = 4_000
export const MUTED_HINT_COOLDOWN_MS = 20_000
export const STAGE_ZOOMS = [100, 125, 150] as const

export type StageZoom = (typeof STAGE_ZOOMS)[number]
export type DirectMediaStopReason =
  | 'user'
  | 'unload'
  | 'account'
  | 'takeover'
  | 'switch-room'
  | 'peer-ended'
  | 'unavailable'
  | DirectMediaSystemStopReason

export interface DirectMediaPeer {
  memberId: string
  name: string
}

/**
 * 仅双人私聊显示入口：群聊、自我对话、话题房与缺少对端成员时返回 null。
 */
export function resolveDirectMediaPeer(
  room: { direct: boolean; isSelfChat?: boolean; topic?: unknown },
  people: ReadonlyArray<{ memberId: string; name?: string }>,
  me: string,
  title = '',
): DirectMediaPeer | null {
  if (!room.direct || room.isSelfChat || room.topic) return null
  const others = people.filter((person) => person.memberId && person.memberId !== me)
  if (others.length !== 1) return null
  const peer = others[0]!
  return { memberId: peer.memberId, name: peer.name || title || '对方' }
}

export interface FloatingReaction {
  id: number
  emoji: DirectMediaReaction
  from: 'me' | 'peer'
  offset: number
}

export type DirectMediaNoticeAction = 'open-settings' | 'retry'

export interface DirectMediaNotice {
  tone: 'info' | 'warning' | 'error'
  text: string
  action?: DirectMediaNoticeAction
  settingsKind?: DirectMediaPrivacyKind
}

export interface ScreenPickerState {
  open: boolean
  loading: boolean
  error: string
  sources: DirectMediaScreenSource[]
  roomId: string
  forceTakeover: boolean
}

type DeviceKind = 'camera' | 'microphone'

const SYSTEM_STOP_TEXT: Record<DirectMediaSystemStopReason, string> = {
  sleep: '电脑进入睡眠，已停止摄像头与共享',
  lock: '屏幕已锁定，已停止摄像头与共享',
  'window-close': '窗口已关闭，已停止摄像头与共享',
  logout: '已退出登录，已停止摄像头与共享',
}

function createSessionId() {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  } catch {
    /* 回落到随机串 */
  }
  return `dm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

function mediaDevices(): MediaDevices | undefined {
  return typeof navigator === 'undefined' ? undefined : navigator.mediaDevices
}

function failureText(kind: MediaFailureKind, device: 'camera' | 'microphone' | 'screen'): string {
  const name = device === 'camera' ? '摄像头' : device === 'microphone' ? '麦克风' : '屏幕录制'
  if (kind === 'denied') {
    return device === 'screen'
      ? '没有屏幕录制权限，请在系统设置中允许 WAO 录制屏幕后重试'
      : `没有${name}权限，请在浏览器或系统设置中允许 WAO 使用${name}`
  }
  if (kind === 'missing') return device === 'screen' ? '没有找到可共享的屏幕或窗口' : `没有检测到${name}，请连接后重试`
  if (kind === 'busy') return `${name}正被其他应用使用，请关闭后重试`
  if (kind === 'unsupported') return device === 'screen' ? '当前浏览器暂不支持共享屏幕' : `当前浏览器暂不支持使用${name}`
  return `${name}暂时无法开启，请稍后重试`
}

function stopTrack(track: MediaStreamTrack | null | undefined) {
  if (!track) return
  track.onended = null
  try {
    track.stop()
  } catch {
    /* 已停止 */
  }
}

export const useDirectMedia = defineStore('directMedia', () => {
  const session = useSessionStore()
  const sessionId = ref(createSessionId())

  /* ---------------- 房间与服务端状态 ---------------- */
  const activeRoomId = ref('')
  const peers = ref<Record<string, DirectMediaPeer>>({})
  const roomStates = ref<Record<string, DirectMediaState>>({})
  const surfaces = ref<string[]>([])

  /* ---------------- 本地采集 ---------------- */
  const cameraOn = ref(false)
  const screenOn = ref(false)
  const micOn = ref(false)
  const watching = ref(false)
  const cameraTrack = shallowRef<MediaStreamTrack | null>(null)
  const screenTrack = shallowRef<MediaStreamTrack | null>(null)
  const micTrack = shallowRef<MediaStreamTrack | null>(null)
  const localCamera = shallowRef<MediaStream | null>(null)
  const localScreen = shallowRef<MediaStream | null>(null)
  const localAudio = shallowRef<MediaStream | null>(null)
  const screenSourceLabel = ref('')
  const busy = ref<'' | 'camera' | 'screen' | 'microphone' | 'watch'>('')
  let nativeCapture: NativeScreenCapture | null = null
  let screenStartedAt = 0
  let screenPresenceConfirmed = false

  /* ---------------- 远端媒体与连接 ---------------- */
  const remoteCamera = shallowRef<MediaStream | null>(null)
  const remoteScreen = shallowRef<MediaStream | null>(null)
  const remoteAudio = shallowRef<MediaStream | null>(null)
  const connection = ref<DirectMediaConnectionStatus>('idle')
  const quality = ref<DirectMediaQuality>({ level: 'good', rttMs: null, lossPct: null, fps: null })
  const speaking = ref({ local: false, remote: false })
  const mutedSpeechHint = ref(false)
  let mutedHintTimer: ReturnType<typeof setTimeout> | undefined
  let mutedHintShownAt = 0
  let engine: DirectMediaEngine | null = null
  let engineTarget = ''
  let engineCid = ''
  let peerCid = ''

  /* ---------------- 设备 ---------------- */
  const devices = ref<MediaDeviceInventory>({ cameras: [], microphones: [], speakers: [] })
  const selectedDevices = ref({ camera: '', microphone: '', speaker: '' })
  const speakerSelectable = ref(supportsSpeakerSelection())

  /* ---------------- 界面 ---------------- */
  const companionCollapsed = ref(false)
  const focusPeer = ref(false)
  const layoutMode = ref<'docked' | 'corner'>('docked')
  const pipPosition = ref<{ x: number; y: number } | null>(null)
  const stageZoom = ref<StageZoom>(100)
  const stagePan = ref({ x: 0, y: 0 })
  const stageFullscreen = ref(false)
  const chatDrawerOpen = ref(true)
  const devicePanelOpen = ref(false)
  const reactions = ref<FloatingReaction[]>([])
  const notice = ref<DirectMediaNotice | null>(null)
  const picker = ref<ScreenPickerState>({
    open: false,
    loading: false,
    error: '',
    sources: [],
    roomId: '',
    forceTakeover: false,
  })
  let reactionSeq = 0
  const reactionTimers = new Set<ReturnType<typeof setTimeout>>()

  /* ---------------- 计时器 ---------------- */
  let heartbeat: ReturnType<typeof setInterval> | undefined
  let poller: ReturnType<typeof setInterval> | undefined
  let presenceQueue: Promise<unknown> = Promise.resolve()

  const voice = new VoiceActivityMonitor({
    onSpeakingChange(source, value) {
      speaking.value = { ...speaking.value, [source]: value }
      if (source === 'local' && value && !micOn.value && micTrack.value) showMutedHint()
    },
  })

  const myId = () => session.userId

  /* ================= 计算属性 ================= */
  const hasLocalCapture = computed(() => cameraOn.value || screenOn.value || !!micTrack.value)
  const engaged = computed(() => !!activeRoomId.value && (hasLocalCapture.value || watching.value))
  const activePeer = computed(() => (activeRoomId.value ? peers.value[activeRoomId.value] ?? null : null))
  const activePeerState = computed(() => peerStateFor(activeRoomId.value))
  const surfaceVisible = computed(() => !!activeRoomId.value && surfaces.value.includes(activeRoomId.value))
  const showFloatingPip = computed(
    () => engaged.value && (!surfaceVisible.value || layoutMode.value === 'corner'),
  )
  const screenOwner = computed<'me' | 'peer' | null>(() => {
    if (screenOn.value) return 'me'
    if (watching.value && activePeerState.value?.screenOn) return 'peer'
    return null
  })
  const stageStream = computed(() =>
    screenOwner.value === 'me' ? localScreen.value : screenOwner.value === 'peer' ? remoteScreen.value : null,
  )
  const peerCameraVisible = computed(() => watching.value && !!activePeerState.value?.cameraOn)
  const anyCamera = computed(() => cameraOn.value || peerCameraVisible.value)

  function participantsFor(roomId: string): DirectMediaParticipant[] {
    return roomId ? roomStates.value[roomId]?.participants ?? [] : []
  }

  function peerStateFor(roomId: string): DirectMediaParticipant | null {
    const peer = roomId ? peers.value[roomId] : undefined
    if (!peer) return null
    const all = participantsFor(roomId).filter((item) => item.memberId === peer.memberId)
    return all.find((item) => item.cameraOn || item.screenOn || item.audioOn || item.watching) ?? all[0] ?? null
  }

  function selfStateFor(roomId: string): DirectMediaParticipant | null {
    return participantsFor(roomId).find((item) => item.memberId === myId() && item.sessionId === sessionId.value) ?? null
  }

  function isActiveRoom(roomId: string) {
    return !!roomId && activeRoomId.value === roomId && engaged.value
  }

  /** 顶栏非对称提示：对方开启、而本端尚未观看时展示柔和胶囊。 */
  function peerInvite(roomId: string): { camera: boolean; screen: boolean } {
    const state = peerStateFor(roomId)
    if (!state) return { camera: false, screen: false }
    const viewing = isActiveRoom(roomId) && watching.value
    return { camera: state.cameraOn && !viewing, screen: state.screenOn && !viewing }
  }

  /* ================= 服务端状态 ================= */
  function applyState(roomId: string, state: DirectMediaState) {
    const previous = roomStates.value[roomId]
    roomStates.value = {
      ...roomStates.value,
      [roomId]: {
        roomId,
        participants: state.participants,
        iceServers: state.iceServers.length ? state.iceServers : previous?.iceServers ?? [],
      },
    }
    if (roomId === activeRoomId.value) reconcileActiveRoom()
  }

  async function refreshRoomState(roomId: string) {
    if (!roomId || !session.userId) return
    try {
      applyState(roomId, await readDirectMediaState(roomId))
    } catch {
      /* 读取失败保留上次状态，不清空提示。 */
    }
  }

  function reconcileActiveRoom() {
    const roomId = activeRoomId.value
    if (!roomId || !engaged.value) return
    const peer = peerStateFor(roomId)
    const self = selfStateFor(roomId)
    // 对方在另一端确认接管了屏幕共享：服务端已将本端 screenOn 置为 false（或移除了纯看屏条目）。
    if (
      screenOn.value &&
      peer?.screenOn &&
      (!self || !self.screenOn) &&
      (screenPresenceConfirmed || Date.now() - screenStartedAt > 1_500)
    ) {
      void stopScreenShare({ silent: true })
      toast('对方开始共享屏幕，你的共享已结束', 'ri-computer-line')
    }
    // 仅观看且对方已全部关闭：安静结束观看。
    if (!hasLocalCapture.value && watching.value && (!peer || (!peer.cameraOn && !peer.screenOn))) {
      void stopAll('peer-ended')
      return
    }
    syncEngine()
  }

  /* ================= 引擎 ================= */
  function peerEngaged(state: DirectMediaParticipant | null) {
    return !!state && !!state.sessionId && (state.cameraOn || state.screenOn || state.audioOn || state.watching)
  }

  function closeEngine(sendBye = false) {
    const current = engine
    engine = null
    engineTarget = ''
    engineCid = ''
    peerCid = ''
    current?.close(sendBye)
    remoteCamera.value = null
    remoteScreen.value = null
    remoteAudio.value = null
    voice.detach('remote')
    connection.value = 'idle'
    quality.value = { level: 'good', rttMs: null, lossPct: null, fps: null }
  }

  function syncEngine() {
    const roomId = activeRoomId.value
    const peer = activePeer.value
    const state = peerStateFor(roomId)
    if (!engaged.value || !peer || !state || !peerEngaged(state)) {
      if (engine) closeEngine()
      return
    }
    if (engine && engineTarget === state.sessionId) return
    createEngine(roomId, peer, state.sessionId)
  }

  function createEngine(roomId: string, peer: DirectMediaPeer, peerSessionId: string) {
    if (engine) closeEngine()
    const cid = createSessionId()
    const created: DirectMediaEngine = new DirectMediaEngine({
      myMemberId: myId(),
      peerMemberId: peer.memberId,
      iceServers: (roomStates.value[roomId]?.iceServers ?? []) as RTCIceServer[],
      sendSignal: (kind, payload) => signal(roomId, peer.memberId, peerSessionId, kind, { ...payload, cid }),
      onRemoteStreams(streams) {
        if (engine !== created) return
        remoteCamera.value = streams.camera ?? null
        remoteScreen.value = streams.screen ?? null
        remoteAudio.value = streams.audio ?? null
        voice.attach('remote', remoteAudio.value)
      },
      onStatus(status) {
        if (engine === created) connection.value = status
      },
      onQuality(value) {
        if (engine === created) quality.value = value
      },
      onReaction(emoji) {
        spawnReaction(emoji, 'peer')
      },
    })
    engine = markRaw(created)
    engineTarget = peerSessionId
    engineCid = cid
    connection.value = 'connecting'
    if (cameraTrack.value) void created.setLocalTrack('camera', cameraTrack.value)
    if (screenTrack.value) void created.setLocalTrack('screen', screenTrack.value)
    if (micTrack.value && micOn.value) void created.setLocalTrack('audio', micTrack.value)
  }

  async function signal(
    roomId: string,
    toMemberId: string,
    toSessionId: string,
    kind: DirectMediaSignalKind | EngineSignalKind,
    payload: Record<string, unknown>,
  ) {
    await sendDirectMediaSignal(roomId, { fromSessionId: sessionId.value, toMemberId, toSessionId, kind, payload })
  }

  async function pushLocalTrack(kind: DirectMediaTrackKind, track: MediaStreamTrack | null) {
    if (!engine) {
      syncEngine()
      return
    }
    await engine.setLocalTrack(kind, track)
  }

  /* ================= 在线状态与心跳 ================= */
  function presenceBody(force = false): DirectMediaPresenceRequest {
    return {
      sessionId: sessionId.value,
      cameraOn: cameraOn.value,
      screenOn: screenOn.value,
      audioOn: micOn.value,
      watching: watching.value,
      ...(force ? { forceTakeoverScreen: true } : {}),
    }
  }

  function pushPresence(force = false): Promise<void> {
    const roomId = activeRoomId.value
    if (!roomId) return Promise.resolve()
    const body = presenceBody(force)
    const run = async () => {
      const state = await reportDirectMediaPresence(roomId, body)
      if (state && state.participants.length) applyState(roomId, state)
    }
    const next = presenceQueue.then(run, run)
    presenceQueue = next.catch(() => undefined)
    return next
  }

  function postOffline(roomId: string) {
    if (!roomId) return
    void reportDirectMediaPresence(roomId, {
      sessionId: sessionId.value,
      cameraOn: false,
      screenOn: false,
      audioOn: false,
      watching: false,
    }).catch(() => undefined)
  }

  function ensureHeartbeat() {
    if (heartbeat !== undefined) return
    heartbeat = setInterval(() => {
      if (!engaged.value) return
      pushPresence().catch((error: unknown) => {
        if (isScreenShareConflict(error)) {
          void stopScreenShare({ silent: true })
          toast('对方开始共享屏幕，你的共享已结束', 'ri-computer-line')
          return
        }
        const status = (error as { response?: { status?: number } })?.response?.status
        if (status === 403 || status === 404) void stopAll('unavailable')
      })
    }, DIRECT_MEDIA_HEARTBEAT_MS)
  }

  function stopHeartbeat() {
    if (heartbeat !== undefined) clearInterval(heartbeat)
    heartbeat = undefined
  }

  function syncPolling() {
    const needed = isNativeChatProtocol() && (surfaces.value.length > 0 || engaged.value)
    if (needed && poller === undefined) {
      poller = setInterval(() => {
        const rooms = new Set([...surfaces.value, activeRoomId.value].filter(Boolean))
        for (const roomId of rooms) void refreshRoomState(roomId)
      }, DIRECT_MEDIA_POLL_MS)
    } else if (!needed && poller !== undefined) {
      clearInterval(poller)
      poller = undefined
    }
  }

  /* ================= 会话准备 ================= */
  async function prepareRoom(roomId: string, peer?: DirectMediaPeer): Promise<boolean> {
    if (!roomId || !session.userId) return false
    if (peer) peers.value = { ...peers.value, [roomId]: peer }
    if (!peers.value[roomId]) return false
    if (activeRoomId.value && activeRoomId.value !== roomId && engaged.value) {
      const previous = peers.value[activeRoomId.value]?.name
      await stopAll('switch-room')
      if (previous) toast(`已结束与${previous}的伴随画面`, 'ri-video-off-line')
    }
    activeRoomId.value = roomId
    if (!roomStates.value[roomId]) await refreshRoomState(roomId)
    return true
  }

  function setNotice(kind: MediaFailureKind, device: 'camera' | 'microphone' | 'screen') {
    if (kind === 'cancelled') return
    const settingsKind: DirectMediaPrivacyKind | undefined =
      kind === 'denied' && device !== 'microphone' && canOpenPrivacySettings() ? device : undefined
    notice.value = {
      tone: kind === 'denied' || kind === 'missing' ? 'warning' : 'error',
      text: failureText(kind, device),
      ...(settingsKind ? { action: 'open-settings' as const, settingsKind } : {}),
    }
  }

  function clearNotice() {
    notice.value = null
  }

  async function runNoticeAction() {
    const current = notice.value
    if (!current) return
    if (current.action === 'open-settings' && current.settingsKind) {
      const opened = await openPrivacySettings(current.settingsKind)
      if (opened) notice.value = null
    } else if (current.action === 'retry') {
      retryConnection()
      notice.value = null
    }
  }

  function afterCaptureChange() {
    if (!activeRoomId.value) return
    if (!engaged.value) {
      void stopAll('user')
      return
    }
    ensureHeartbeat()
    syncPolling()
  }

  /* ================= 摄像头 ================= */
  async function startCamera(roomId: string, peer?: DirectMediaPeer) {
    if (busy.value || (cameraOn.value && activeRoomId.value === roomId)) return
    const media = mediaDevices()
    if (!media?.getUserMedia) {
      setNotice('unsupported', 'camera')
      return
    }
    busy.value = 'camera'
    let track: MediaStreamTrack | null = null
    try {
      if (!(await prepareRoom(roomId, peer))) return
      track = await acquireCameraTrack(media, selectedDevices.value.camera || undefined)
      if (activeRoomId.value !== roomId) {
        stopTrack(track)
        return
      }
      bindCameraTrack(track)
      cameraOn.value = true
      watching.value = true
      notice.value = null
      await pushPresence().catch(() => undefined)
      await pushLocalTrack('camera', track)
      afterCaptureChange()
      void refreshDevices()
    } catch (error) {
      stopTrack(track)
      if (track && cameraTrack.value === track) {
        cameraTrack.value = null
        localCamera.value = null
        cameraOn.value = false
      }
      setNotice(classifyMediaError(error), 'camera')
      if (!engaged.value) activeRoomId.value = ''
    } finally {
      busy.value = ''
    }
  }

  function bindCameraTrack(track: MediaStreamTrack) {
    track.onended = () => void handleDeviceLost('camera', track)
    cameraTrack.value = track
    localCamera.value = markRaw(new MediaStream([track]))
    const id = track.getSettings?.().deviceId
    if (id) selectedDevices.value = { ...selectedDevices.value, camera: id }
  }

  async function stopCamera() {
    if (!cameraOn.value && !cameraTrack.value) return
    const track = cameraTrack.value
    cameraOn.value = false
    cameraTrack.value = null
    localCamera.value = null
    focusPeer.value = false
    await engine?.setLocalTrack('camera', null)
    stopTrack(track)
    if (!engaged.value || (!hasLocalCapture.value && !peerStateFor(activeRoomId.value)?.cameraOn && !peerStateFor(activeRoomId.value)?.screenOn)) {
      await stopAll('user')
      return
    }
    await pushPresence().catch(() => undefined)
  }

  /* ================= 麦克风（默认静音，显式开麦） ================= */
  async function toggleMicrophone() {
    if (busy.value) return
    if (micOn.value) {
      micOn.value = false
      await engine?.replaceTrack('audio', null)
      await pushPresence().catch(() => undefined)
      return
    }
    if (micTrack.value) {
      micOn.value = true
      mutedSpeechHint.value = false
      if (engine?.hasSender('audio')) await engine.replaceTrack('audio', micTrack.value)
      else await pushLocalTrack('audio', micTrack.value)
      await pushPresence().catch(() => undefined)
      return
    }
    const media = mediaDevices()
    if (!media?.getUserMedia || !activeRoomId.value) {
      setNotice('unsupported', 'microphone')
      return
    }
    busy.value = 'microphone'
    try {
      const track = await acquireMicrophoneTrack(media, selectedDevices.value.microphone || undefined)
      bindMicTrack(track)
      micOn.value = true
      await pushLocalTrack('audio', track)
      await pushPresence().catch(() => undefined)
      afterCaptureChange()
    } catch (error) {
      setNotice(classifyMediaError(error), 'microphone')
    } finally {
      busy.value = ''
    }
  }

  function bindMicTrack(track: MediaStreamTrack) {
    track.onended = () => void handleDeviceLost('microphone', track)
    micTrack.value = track
    localAudio.value = markRaw(new MediaStream([track]))
    voice.attach('local', localAudio.value)
    const id = track.getSettings?.().deviceId
    if (id) selectedDevices.value = { ...selectedDevices.value, microphone: id }
  }

  function releaseMicrophone() {
    const track = micTrack.value
    micTrack.value = null
    localAudio.value = null
    micOn.value = false
    voice.detach('local')
    stopTrack(track)
  }

  function showMutedHint() {
    const now = Date.now()
    if (now - mutedHintShownAt < MUTED_HINT_COOLDOWN_MS) return
    mutedHintShownAt = now
    mutedSpeechHint.value = true
    if (mutedHintTimer !== undefined) clearTimeout(mutedHintTimer)
    mutedHintTimer = setTimeout(() => {
      mutedSpeechHint.value = false
      mutedHintTimer = undefined
    }, MUTED_HINT_MS)
  }

  function dismissMutedHint() {
    mutedSpeechHint.value = false
  }

  /* ================= 共享屏幕 ================= */
  async function startScreenShare(roomId: string, peer?: DirectMediaPeer) {
    if (busy.value || (screenOn.value && activeRoomId.value === roomId)) return
    busy.value = 'screen'
    try {
      if (!(await prepareRoom(roomId, peer))) return
      let force = false
      if (peerStateFor(roomId)?.screenOn) {
        const ok = await confirmTakeover()
        if (!ok) {
          if (!engaged.value) activeRoomId.value = ''
          return
        }
        force = true
      }
      if (await detectNativeScreenCapture()) {
        picker.value = { open: true, loading: true, error: '', sources: [], roomId, forceTakeover: force }
        busy.value = ''
        await refreshScreenSources()
        return
      }
      const media = mediaDevices()
      if (!media?.getDisplayMedia) {
        setNotice('unsupported', 'screen')
        if (!engaged.value) activeRoomId.value = ''
        return
      }
      let track: MediaStreamTrack
      try {
        track = await acquireDisplayTrack(media)
      } catch (error) {
        setNotice(classifyMediaError(error), 'screen')
        if (!engaged.value) activeRoomId.value = ''
        return
      }
      const label = track.label && !/^screen:|^window:/i.test(track.label) ? track.label : '屏幕'
      await commitScreenTrack(roomId, track, label, force)
    } finally {
      if (busy.value === 'screen') busy.value = ''
    }
  }

  function confirmTakeover() {
    return confirmDialog({
      title: '接管屏幕共享？',
      description: '对方正在共享屏幕，是否接管并切换为你的屏幕？',
      confirmLabel: '接管并共享',
      danger: false,
    })
  }

  async function refreshScreenSources() {
    picker.value = { ...picker.value, loading: true, error: '' }
    try {
      const sources = await listNativeScreenSources()
      picker.value = {
        ...picker.value,
        loading: false,
        sources,
        error: sources.length ? '' : 'empty',
      }
    } catch (error) {
      picker.value = {
        ...picker.value,
        loading: false,
        sources: [],
        error: classifyMediaError(error) === 'denied' ? 'denied' : 'failed',
      }
    }
  }

  function closeScreenPicker() {
    const roomId = picker.value.roomId
    picker.value = { open: false, loading: false, error: '', sources: [], roomId: '', forceTakeover: false }
    if (roomId && roomId === activeRoomId.value && !engaged.value) activeRoomId.value = ''
  }

  async function chooseScreenSource(source: DirectMediaScreenSource) {
    const { roomId, forceTakeover } = picker.value
    if (!roomId || busy.value) return
    busy.value = 'screen'
    try {
      let capture: NativeScreenCapture
      try {
        capture = await startNativeScreenCapture(source)
      } catch (error) {
        const kind = classifyMediaError(error)
        picker.value = { ...picker.value, error: kind === 'denied' ? 'denied' : 'failed' }
        return
      }
      picker.value = { open: false, loading: false, error: '', sources: [], roomId: '', forceTakeover: false }
      nativeCapture = capture
      const label = source.kind === 'display' ? source.title || '整个屏幕' : source.appName || source.title || '应用窗口'
      await commitScreenTrack(roomId, capture.track, label, forceTakeover)
    } finally {
      if (busy.value === 'screen') busy.value = ''
    }
  }

  async function commitScreenTrack(roomId: string, track: MediaStreamTrack, label: string, force: boolean) {
    if (activeRoomId.value !== roomId) activeRoomId.value = roomId
    track.onended = () => void stopScreenShare()
    screenTrack.value = track
    localScreen.value = markRaw(new MediaStream([track]))
    screenSourceLabel.value = label
    screenOn.value = true
    watching.value = true
    screenStartedAt = Date.now()
    screenPresenceConfirmed = false
    stageZoom.value = 100
    stagePan.value = { x: 0, y: 0 }
    notice.value = null
    try {
      await pushPresence(force)
      screenPresenceConfirmed = true
    } catch (error) {
      if (!isScreenShareConflict(error)) {
        // 网络失败不阻断共享，心跳会继续补报。
      } else if (await confirmTakeover()) {
        try {
          await pushPresence(true)
          screenPresenceConfirmed = true
        } catch {
          await releaseScreen()
          notice.value = { tone: 'error', text: '暂时无法接管屏幕共享，请稍后重试' }
          afterCaptureChange()
          return
        }
      } else {
        await releaseScreen()
        await pushPresence().catch(() => undefined)
        afterCaptureChange()
        return
      }
    }
    await pushLocalTrack('screen', track)
    afterCaptureChange()
  }

  async function releaseScreen() {
    const track = screenTrack.value
    screenOn.value = false
    screenPresenceConfirmed = false
    screenTrack.value = null
    localScreen.value = null
    screenSourceLabel.value = ''
    stageFullscreen.value = false
    stageZoom.value = 100
    stagePan.value = { x: 0, y: 0 }
    await engine?.setLocalTrack('screen', null)
    stopTrack(track)
    const capture = nativeCapture
    nativeCapture = null
    await capture?.stop()
  }

  async function stopScreenShare(options: { silent?: boolean } = {}) {
    if (!screenOn.value && !screenTrack.value) return
    await releaseScreen()
    if (!engaged.value || (!hasLocalCapture.value && !peerStateFor(activeRoomId.value)?.cameraOn && !peerStateFor(activeRoomId.value)?.screenOn)) {
      await stopAll('user')
      return
    }
    if (!options.silent) await pushPresence().catch(() => undefined)
    else void pushPresence().catch(() => undefined)
  }

  /* ================= 观看（单向接收，不采集） ================= */
  async function watchPeer(roomId: string, peer?: DirectMediaPeer) {
    if (busy.value) return
    busy.value = 'watch'
    try {
      if (!(await prepareRoom(roomId, peer))) return
      watching.value = true
      await pushPresence().catch(() => undefined)
      syncEngine()
      afterCaptureChange()
    } finally {
      busy.value = ''
    }
  }

  /* ================= 统一停止 ================= */
  function releaseLocalMedia() {
    stopTrack(cameraTrack.value)
    stopTrack(screenTrack.value)
    cameraTrack.value = null
    screenTrack.value = null
    localCamera.value = null
    localScreen.value = null
    releaseMicrophone()
    const capture = nativeCapture
    nativeCapture = null
    void capture?.stop()
  }

  async function stopAll(reason: DirectMediaStopReason = 'user') {
    const roomId = activeRoomId.value
    const wasEngaged = engaged.value || !!cameraTrack.value || !!screenTrack.value || !!micTrack.value
    releaseLocalMedia()
    closeEngine(reason !== 'unload' && reason !== 'takeover' && wasEngaged)
    voice.dispose()
    stopHeartbeat()
    if (roomId && wasEngaged && reason !== 'takeover') {
      if (reason === 'unload') sendDirectMediaOfflineKeepalive(roomId, sessionId.value)
      else postOffline(roomId)
    }
    cameraOn.value = false
    screenOn.value = false
    micOn.value = false
    watching.value = false
    activeRoomId.value = ''
    screenSourceLabel.value = ''
    speaking.value = { local: false, remote: false }
    mutedSpeechHint.value = false
    if (mutedHintTimer !== undefined) clearTimeout(mutedHintTimer)
    mutedHintTimer = undefined
    stageFullscreen.value = false
    stageZoom.value = 100
    stagePan.value = { x: 0, y: 0 }
    focusPeer.value = false
    layoutMode.value = 'docked'
    devicePanelOpen.value = false
    if (picker.value.open) closeScreenPicker()
    for (const timer of reactionTimers) clearTimeout(timer)
    reactionTimers.clear()
    reactions.value = []
    syncPolling()
  }

  /* ================= 轻表情 ================= */
  function spawnReaction(emoji: DirectMediaReaction, from: 'me' | 'peer') {
    const id = ++reactionSeq
    const offset = (id * 37) % 64
    reactions.value = [...reactions.value.slice(-5), { id, emoji, from, offset }]
    const timer = setTimeout(() => {
      reactionTimers.delete(timer)
      reactions.value = reactions.value.filter((item) => item.id !== id)
    }, REACTION_LIFETIME_MS)
    reactionTimers.add(timer)
  }

  async function sendReaction(emoji: DirectMediaReaction) {
    if (!isReaction(emoji) || !engaged.value) return
    spawnReaction(emoji, 'me')
    const roomId = activeRoomId.value
    const peer = activePeer.value
    const state = peerStateFor(roomId)
    if (!peer || !state?.sessionId) return
    await signal(roomId, peer.memberId, state.sessionId, 'reaction', { emoji }).catch(() => undefined)
  }

  /* ================= 设备热切换 ================= */
  async function refreshDevices() {
    try {
      devices.value = await listMediaDevices(mediaDevices())
    } catch {
      /* 枚举失败保留原列表 */
    }
    speakerSelectable.value = supportsSpeakerSelection()
  }

  async function switchCamera(deviceId: string) {
    const media = mediaDevices()
    if (!media?.getUserMedia || !deviceId) return
    selectedDevices.value = { ...selectedDevices.value, camera: deviceId }
    if (!cameraTrack.value) return
    const previous = cameraTrack.value
    try {
      const next = await acquireCameraTrack(media, deviceId)
      if (cameraTrack.value !== previous) {
        stopTrack(next)
        return
      }
      bindCameraTrack(next)
      await engine?.replaceTrack('camera', next)
      stopTrack(previous)
    } catch (error) {
      setNotice(classifyMediaError(error), 'camera')
    }
  }

  async function switchMicrophone(deviceId: string) {
    const media = mediaDevices()
    if (!media?.getUserMedia || !deviceId) return
    selectedDevices.value = { ...selectedDevices.value, microphone: deviceId }
    if (!micTrack.value) return
    const previous = micTrack.value
    try {
      const next = await acquireMicrophoneTrack(media, deviceId)
      if (micTrack.value !== previous) {
        stopTrack(next)
        return
      }
      bindMicTrack(next)
      if (micOn.value) await engine?.replaceTrack('audio', next)
      stopTrack(previous)
    } catch (error) {
      setNotice(classifyMediaError(error), 'microphone')
    }
  }

  function switchSpeaker(deviceId: string) {
    if (!speakerSelectable.value) return
    selectedDevices.value = { ...selectedDevices.value, speaker: deviceId }
  }

  /** 热插拔：当前设备被拔出时切到剩余的第一个设备，没有可用设备再关闭并提示。 */
  async function handleDeviceLost(kind: DeviceKind, track: MediaStreamTrack) {
    const current = kind === 'camera' ? cameraTrack.value : micTrack.value
    if (current !== track) return
    await refreshDevices()
    const list = kind === 'camera' ? devices.value.cameras : devices.value.microphones
    const lostId = track.getSettings?.().deviceId
    const fallback = list.find((item) => item.deviceId !== lostId)
    if (fallback) {
      if (kind === 'camera') await switchCamera(fallback.deviceId)
      else await switchMicrophone(fallback.deviceId)
      if ((kind === 'camera' ? cameraTrack.value : micTrack.value) !== track) return
    }
    if (kind === 'camera') {
      await stopCamera()
      notice.value = { tone: 'warning', text: '摄像头已断开，伴随画面已关闭' }
    } else {
      releaseMicrophone()
      await engine?.setLocalTrack('audio', null)
      notice.value = { tone: 'warning', text: '麦克风已断开，已切换为静音' }
      await pushPresence().catch(() => undefined)
    }
  }

  async function onDeviceChange() {
    await refreshDevices()
    if (cameraTrack.value?.readyState === 'ended') await handleDeviceLost('camera', cameraTrack.value)
    if (micTrack.value?.readyState === 'ended') await handleDeviceLost('microphone', micTrack.value)
  }

  /* ================= 网络 ================= */
  function retryConnection() {
    if (!engine) {
      syncEngine()
      return
    }
    engine.retry()
  }

  function onOnline() {
    if (!engaged.value) return
    void refreshRoomState(activeRoomId.value)
    engine?.scheduleIceRestart(true)
  }

  /* ================= 界面操作 ================= */
  function setStageZoom(value: StageZoom) {
    stageZoom.value = value
    if (value === 100) stagePan.value = { x: 0, y: 0 }
  }

  function cycleStageZoom() {
    const index = STAGE_ZOOMS.indexOf(stageZoom.value)
    setStageZoom(STAGE_ZOOMS[(index + 1) % STAGE_ZOOMS.length] ?? 100)
  }

  function setStagePan(x: number, y: number) {
    stagePan.value = { x, y }
  }

  function toggleStageFullscreen(value = !stageFullscreen.value) {
    stageFullscreen.value = value && !!screenOwner.value
    if (stageFullscreen.value) chatDrawerOpen.value = true
  }

  function toggleChatDrawer(value = !chatDrawerOpen.value) {
    chatDrawerOpen.value = value
  }

  function toggleCompanion(value = !companionCollapsed.value) {
    companionCollapsed.value = value
  }

  function toggleFocusPeer(value = !focusPeer.value) {
    focusPeer.value = value && peerCameraVisible.value
  }

  function setLayoutMode(mode: 'docked' | 'corner') {
    layoutMode.value = mode
    if (mode === 'docked') pipPosition.value = null
  }

  function setPipPosition(position: { x: number; y: number } | null) {
    pipPosition.value = position
  }

  function setDevicePanel(open: boolean) {
    devicePanelOpen.value = open
    if (open) void refreshDevices()
  }

  /* ================= 页面接入 ================= */
  function attachSurface(roomId: string, peer: DirectMediaPeer) {
    if (!roomId || !peer.memberId) return
    peers.value = { ...peers.value, [roomId]: peer }
    if (!surfaces.value.includes(roomId)) surfaces.value = [...surfaces.value, roomId]
    void refreshRoomState(roomId)
    syncPolling()
  }

  function detachSurface(roomId: string) {
    surfaces.value = surfaces.value.filter((item) => item !== roomId)
    if (roomId === activeRoomId.value) stageFullscreen.value = false
    syncPolling()
  }

  /* ================= SSE 事件 ================= */
  function handleEvent(event: DirectMediaEvent) {
    if (!session.userId) return
    if (event.event === 'state') {
      applyState(event.roomId, event.data)
      return
    }
    if (event.event === 'takeover') {
      if (event.data.oldSessionId !== sessionId.value) return
      const wasEngaged = engaged.value || !!cameraTrack.value || !!screenTrack.value
      void stopAll('takeover')
      if (wasEngaged) toast('已在其他设备开启', 'ri-device-line')
      return
    }
    handleSignal(event.roomId, event.data)
  }

  function handleSignal(roomId: string, data: Extract<DirectMediaEvent, { event: 'signal' }>['data']) {
    if (data.toSessionId && data.toSessionId !== sessionId.value) return
    if (data.fromSessionId === sessionId.value) return
    const peer = peers.value[roomId]
    if (data.fromMemberId && peer && data.fromMemberId !== peer.memberId) return
    if (data.kind === 'reaction') {
      if (roomId === activeRoomId.value && engaged.value && isReaction(data.payload.emoji)) {
        spawnReaction(data.payload.emoji, 'peer')
      }
      return
    }
    // 隐私：未主动开启或观看时，任何来信都不会创建连接。
    if (roomId !== activeRoomId.value || !engaged.value || !peer) return
    if (data.kind === 'bye') {
      if (data.fromSessionId === engineTarget) closeEngine()
      return
    }
    const cid = typeof data.payload.cid === 'string' ? data.payload.cid : ''
    const staleConnection = data.kind === 'offer' && !!cid && !!peerCid && cid !== peerCid
    if (!engine || engineTarget !== data.fromSessionId || staleConnection) {
      if (data.kind !== 'offer') return
      createEngine(roomId, peer, data.fromSessionId)
    }
    if (cid && (data.kind === 'offer' || data.kind === 'answer')) peerCid = cid
    void engine?.handleSignal(data.kind, data.payload)
  }

  /* ================= 生命周期护栏 ================= */
  const unsubscribeEvents = subscribeDirectMediaEvents(handleEvent)
  const stopSystemListener = listenSystemStop((reason) => {
    if (!engaged.value && !cameraTrack.value && !screenTrack.value && !micTrack.value) return
    void stopAll(reason)
    toast(SYSTEM_STOP_TEXT[reason] ?? '已停止摄像头与共享', 'ri-video-off-line')
  })
  const onPageHide = () => {
    if (engaged.value || cameraTrack.value || screenTrack.value || micTrack.value) void stopAll('unload')
  }
  const onBeforeUnload = (event: BeforeUnloadEvent) => {
    // 其他模块要求挽留（未保存草稿）时不提前停流，真正卸载由 pagehide 兜底。
    if (event.defaultPrevented) return
    onPageHide()
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', onPageHide)
    window.addEventListener('beforeunload', onBeforeUnload)
    window.addEventListener('online', onOnline)
  }
  const media = mediaDevices()
  media?.addEventListener?.('devicechange', onDeviceChange)

  watch(
    () => session.readOwner,
    (next, previous) => {
      if (previous && next !== previous) {
        void stopAll('account')
        peers.value = {}
        roomStates.value = {}
        surfaces.value = []
        sessionId.value = createSessionId()
      }
    },
    { flush: 'sync' },
  )

  onScopeDispose(() => {
    void stopAll('unload')
    unsubscribeEvents()
    stopSystemListener()
    if (poller !== undefined) clearInterval(poller)
    poller = undefined
    if (typeof window !== 'undefined') {
      window.removeEventListener('pagehide', onPageHide)
      window.removeEventListener('beforeunload', onBeforeUnload)
      window.removeEventListener('online', onOnline)
    }
    media?.removeEventListener?.('devicechange', onDeviceChange)
  })

  return {
    // 状态
    sessionId,
    activeRoomId,
    peers,
    roomStates,
    surfaces,
    cameraOn,
    screenOn,
    micOn,
    watching,
    busy,
    localCamera,
    localScreen,
    localAudio,
    remoteCamera,
    remoteScreen,
    remoteAudio,
    screenSourceLabel,
    connection,
    quality,
    speaking,
    mutedSpeechHint,
    devices,
    selectedDevices,
    speakerSelectable,
    companionCollapsed,
    focusPeer,
    layoutMode,
    pipPosition,
    stageZoom,
    stagePan,
    stageFullscreen,
    chatDrawerOpen,
    devicePanelOpen,
    reactions,
    notice,
    picker,
    // 计算
    engaged,
    hasLocalCapture,
    activePeer,
    activePeerState,
    surfaceVisible,
    showFloatingPip,
    screenOwner,
    stageStream,
    peerCameraVisible,
    anyCamera,
    // 查询
    peerStateFor,
    peerInvite,
    isActiveRoom,
    // 操作
    attachSurface,
    detachSurface,
    refreshRoomState,
    startCamera,
    stopCamera,
    toggleMicrophone,
    dismissMutedHint,
    startScreenShare,
    refreshScreenSources,
    chooseScreenSource,
    closeScreenPicker,
    stopScreenShare,
    watchPeer,
    stopAll,
    sendReaction,
    refreshDevices,
    switchCamera,
    switchMicrophone,
    switchSpeaker,
    retryConnection,
    setStageZoom,
    cycleStageZoom,
    setStagePan,
    toggleStageFullscreen,
    toggleChatDrawer,
    toggleCompanion,
    toggleFocusPeer,
    setLayoutMode,
    setPipPosition,
    setDevicePanel,
    clearNotice,
    runNoticeAction,
    handleEvent,
  }
})
