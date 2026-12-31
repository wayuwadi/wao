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
import type { DirectCallMode } from '@/api/conversations'
import {
  directMediaEventSeq,
  isScreenShareConflict,
  readDirectMediaSignals,
  readDirectMediaState,
  reportDirectMediaPresence,
  requestLiveKitToken,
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
  canSetNativeWindowFullscreen,
  canUseNativeFloatingPip,
  closeNativeFloatingPip,
  detectNativeScreenCapture,
  listNativeScreenSources,
  listenNativeFloatingPipAction,
  listenNativeFullscreenChanged,
  listenSystemStop,
  openPrivacySettings,
  readDirectMediaCapabilities,
  setNativeWindowFullscreen,
  startNativeScreenCapture,
  syncNativeFloatingPip,
  type NativeScreenCapture,
} from '@/services/directMediaBridge'
import type {
  DirectMediaConnectionStatus,
  DirectMediaDiagnostics,
  DirectMediaLinkPhase,
  DirectMediaPipAction,
  DirectMediaPipScope,
  DirectMediaPipState,
  DirectMediaPointerKind,
  DirectMediaPointerPayload,
  DirectMediaPrivacyKind,
  DirectMediaQuality,
  DirectMediaReaction,
  DirectMediaScreenPreset,
  DirectMediaScreenSource,
  DirectMediaSystemStopReason,
  DirectMediaTrackKind,
  DirectMediaTransportMode,
} from '@/types/directMedia'
import {
  buildDirectMediaPipTitle,
  clampDirectMediaConnectionError,
  directMediaLinkError,
  emptyDiagnostics,
} from '@/types/directMedia'
import {
  acquireCameraTrack,
  acquireDisplayTrack,
  acquireMicrophoneTrack,
  applyTrackContentHint,
  classifyMediaError,
  DirectMediaEngine,
  isReaction,
  listMediaDevices,
  SCREEN_PRESET_CONFIG,
  supportsSpeakerSelection,
  VoiceActivityMonitor,
  type EngineSignalKind,
  type MediaDeviceInventory,
  type MediaFailureKind,
} from '@/utils/directMediaEngine'
import type {
  DirectMediaAnnotationColor,
  DirectMediaAnnotationKind,
  DirectMediaAnnotationPayload,
  DirectMediaAnnotationPoint,
  LiveKitMediaTransport,
  RemoteControlChannel,
} from '@/utils/liveKitMediaTransport'
import { useSessionStore } from './session'

export type {
  DirectMediaAnnotationColor,
  DirectMediaAnnotationKind,
  DirectMediaAnnotationPayload,
  DirectMediaAnnotationPoint,
}

export const DIRECT_MEDIA_HEARTBEAT_MS = 10_000
export const DIRECT_MEDIA_POLL_MS = 5_000
export const NATIVE_PIP_HEARTBEAT_MS = 5_000
export const DIRECT_MEDIA_PIP_SCOPE_KEY = 'wao-direct-media-pip-scope-v1'
export const REACTION_LIFETIME_MS = 1_600
export const POINTER_PULSE_LIFETIME_MS = 1_200
export const POINTER_DOT_IDLE_MS = 2_400
export const ANNOTATION_HOLD_MS = 4_200
export const ANNOTATION_FADE_MS = 800
export const ANNOTATION_LIFETIME_MS = ANNOTATION_HOLD_MS + ANNOTATION_FADE_MS
export const ANNOTATION_MAX_POINTS = 60
export const ANNOTATION_COLORS: readonly DirectMediaAnnotationColor[] = ['amber', 'coral', 'indigo']
const ANNOTATION_MAX_ITEMS = 24
export const MUTED_HINT_MS = 4_000
export const MUTED_HINT_COOLDOWN_MS = 20_000
export const STAGE_ZOOMS = [100, 125, 150] as const
/** 信令信箱补拉：协商与 ICE 期间 400ms，已连接后 1.5s（继续承接重协商 / bye）。 */
export const SIGNAL_POLL_FAST_MS = 400
export const SIGNAL_POLL_IDLE_MS = 1_500
const SIGNAL_BOOST_MS = 8_000
const SEEN_SIGNAL_LIMIT = 600

export type StageFocus = 'screen' | 'peer-camera' | 'my-camera'
export type MicrophoneAccess = 'unknown' | 'prompt' | 'granted' | 'denied'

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

export interface PointerDotState {
  x: number
  y: number
  senderName: string
  ts: number
}

export interface PointerPulseItem {
  id: number
  x: number
  y: number
  senderName: string
  ts: number
}

export type AnnotationTool = 'none' | 'stroke' | 'rect'

export interface ScreenAnnotationItem {
  id: string
  kind: 'stroke' | 'rect'
  color: DirectMediaAnnotationColor
  points: DirectMediaAnnotationPoint[]
  senderName: string
  ts: number
  fading: boolean
}

function clampNorm(value: number): number {
  const clamped = Math.max(0, Math.min(1, value))
  return Math.round(clamped * 10_000) / 10_000
}

function decimateLocalPoints(
  points: ReadonlyArray<DirectMediaAnnotationPoint>,
  maxPoints = ANNOTATION_MAX_POINTS,
): DirectMediaAnnotationPoint[] {
  const valid: DirectMediaAnnotationPoint[] = []
  for (const pt of points) {
    if (!Array.isArray(pt) || pt.length !== 2) continue
    const [x, y] = pt
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    valid.push([clampNorm(x), clampNorm(y)])
  }
  if (valid.length <= maxPoints || maxPoints < 2) return valid
  const sampled: DirectMediaAnnotationPoint[] = []
  const last = valid.length - 1
  for (let i = 0; i < maxPoints; i += 1) {
    const idx = Math.round((i * last) / (maxPoints - 1))
    sampled.push(valid[idx]!)
  }
  return sampled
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
  if (kind === 'no-frame') return '启动共享后没有收到屏幕画面，请检查系统「屏幕与系统录音」权限或重新选择共享源'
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

export function readStoredPipScope(): DirectMediaPipScope {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(DIRECT_MEDIA_PIP_SCOPE_KEY) : null
    return raw === 'always-on-top' ? 'always-on-top' : 'wao-only'
  } catch {
    return 'wao-only'
  }
}

function persistPipScope(scope: DirectMediaPipScope) {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(DIRECT_MEDIA_PIP_SCOPE_KEY, scope)
  } catch {
    /* 存储不可用时仅内存保持 */
  }
}

function hasEndedStream(stream: MediaStream | null | undefined): boolean {
  if (!stream || typeof stream.getTracks !== 'function') return false
  const tracks = stream.getTracks()
  return tracks.length > 0 && tracks.every((track) => track.readyState === 'ended')
}

export const useDirectMedia = defineStore('directMedia', () => {
  const session = useSessionStore()
  const sessionId = ref(createSessionId())

  /* ---------------- 房间与服务端状态 ---------------- */
  const activeRoomId = ref('')
  const peers = ref<Record<string, DirectMediaPeer>>({})
  const roomStates = ref<Record<string, DirectMediaState>>({})
  const surfaces = ref<string[]>([])
  const lastStateEvent = ref<{ seq: number; roomId: string; state: DirectMediaState } | null>(null)
  let stateEventSeq = 0

  /* ---------------- 本地采集 ---------------- */
  const cameraOn = ref(false)
  const screenOn = ref(false)
  const micOn = ref(false)
  /** 用户主动单点麦克风进入纯语音模式（区别于视频/共享伴随态中的开麦）。 */
  const explicitAudioOnly = ref(false)
  const watching = ref(false)
  const cameraTrack = shallowRef<MediaStreamTrack | null>(null)
  const screenTrack = shallowRef<MediaStreamTrack | null>(null)
  const micTrack = shallowRef<MediaStreamTrack | null>(null)
  const localCamera = shallowRef<MediaStream | null>(null)
  const localScreen = shallowRef<MediaStream | null>(null)
  const localAudio = shallowRef<MediaStream | null>(null)
  const screenSourceLabel = ref('')
  /** 本地共享画面已有首帧：与远端 WebRTC 连接状态解耦，预览立即显示。 */
  const localScreenReady = ref(false)
  const busy = ref<'' | 'camera' | 'screen' | 'microphone' | 'watch'>('')
  let nativeCapture: NativeScreenCapture | null = null
  let screenStartedAt = 0
  let screenPresenceConfirmed = false

  /* ---------------- 远端媒体与连接 ---------------- */
  const remoteCamera = shallowRef<MediaStream | null>(null)
  const remoteScreen = shallowRef<MediaStream | null>(null)
  const remoteAudio = shallowRef<MediaStream | null>(null)
  const connection = ref<DirectMediaConnectionStatus>('idle')
  const connectionError = ref<string | undefined>(undefined)
  const quality = ref<DirectMediaQuality>({ level: 'good', rttMs: null, lossPct: null, fps: null })
  const diagnostics = shallowRef<DirectMediaDiagnostics>(emptyDiagnostics())
  /** 浏览器拦截对方声音自动播放（NotAllowedError）时展示「轻点恢复」。 */
  const audioBlocked = ref(false)
  const speaking = ref({ local: false, remote: false })
  const mutedSpeechHint = ref(false)
  let mutedHintTimer: ReturnType<typeof setTimeout> | undefined
  let mutedHintShownAt = 0
  let engine: DirectMediaEngine | LiveKitMediaTransport | null = null
  let engineTarget = ''
  let engineCid = ''
  let peerCid = ''
  let liveKitLoadSeq = 0
  let liveKitLoadingRoomId = ''

  function isLiveKitTransport(
    transport: DirectMediaEngine | LiveKitMediaTransport | null,
  ): transport is LiveKitMediaTransport {
    return !!transport && 'transportMode' in transport && transport.transportMode === 'livekit'
  }
  let signalCursor: number | null = null
  let signalTimer: ReturnType<typeof setTimeout> | undefined
  let signalPolling = false
  let signalBoostUntil = 0
  const seenSignals = new Set<number>()

  /* ---------------- 设备 ---------------- */
  const devices = ref<MediaDeviceInventory>({ cameras: [], microphones: [], speakers: [] })
  const selectedDevices = ref({ camera: '', microphone: '', speaker: '' })
  const speakerSelectable = ref(supportsSpeakerSelection())
  const microphoneAccess = ref<MicrophoneAccess>('unknown')

  /* ---------------- 界面 ---------------- */
  const companionCollapsed = ref(false)
  const companionFocus = ref<'peer' | 'mine' | null>(null)
  const focusPeer = computed(() => companionFocus.value === 'peer')
  const focusMine = computed(() => companionFocus.value === 'mine')
  const stageFocusRequest = ref<StageFocus>('screen')
  const stageFloating = ref(false)
  const layoutMode = ref<'docked' | 'corner'>('docked')
  const pipPosition = ref<{ x: number; y: number } | null>(null)
  const pipMinimizedPosition = ref<{ x: number; y: number } | null>(null)
  const pipMinimized = ref(false)
  const pipScope = ref<DirectMediaPipScope>(readStoredPipScope())
  const pipSyncEpoch = ref(0)
  const stageZoom = ref<StageZoom>(100)
  const stagePan = ref({ x: 0, y: 0 })
  const stageFullscreen = ref(false)
  const chatDrawerOpen = ref(false)
  const devicePanelOpen = ref(false)
  const nativeWindowFullscreenCap = ref(false)
  const nativeFloatingPipCap = ref(false)
  const pipNavigationRequest = ref<{ seq: number; roomId: string; fullscreen: boolean } | null>(null)
  let nativeCapabilitiesLoaded = false
  let nativeCapabilitiesPromise: Promise<void> | null = null
  let nativeWindowFullscreenActive = false
  let suppressNativeFullscreenSync = false
  let nativePipOpen = false
  let nativePipSyncSeq = 0
  let nativePipHeartbeat: ReturnType<typeof setInterval> | undefined
  let pipNavSeq = 0

  function ensureNativeCapabilities(): Promise<void> {
    if (nativeCapabilitiesLoaded) return Promise.resolve()
    if (!canSetNativeWindowFullscreen() && !canUseNativeFloatingPip()) {
      nativeCapabilitiesLoaded = true
      nativeWindowFullscreenCap.value = false
      nativeFloatingPipCap.value = false
      return Promise.resolve()
    }
    if (!nativeCapabilitiesPromise) {
      nativeCapabilitiesPromise = readDirectMediaCapabilities()
        .then((caps) => {
          nativeWindowFullscreenCap.value = caps.nativeWindowFullscreen === true
          nativeFloatingPipCap.value = caps.nativeFloatingPip === true
        })
        .catch(() => {
          nativeWindowFullscreenCap.value = false
          nativeFloatingPipCap.value = false
        })
        .finally(() => {
          nativeCapabilitiesLoaded = true
          nativeCapabilitiesPromise = null
        })
    }
    return nativeCapabilitiesPromise
  }
  const reactions = ref<FloatingReaction[]>([])
  const pointerEnabled = ref(false)
  const allowRemotePointer = ref(true)
  const remotePointerDot = ref<PointerDotState | null>(null)
  const pointerPulses = ref<PointerPulseItem[]>([])
  const annotationTool = ref<AnnotationTool>('none')
  const annotationColor = ref<DirectMediaAnnotationColor>('amber')
  const annotations = ref<ScreenAnnotationItem[]>([])
  const screenPreset = ref<DirectMediaScreenPreset>('detail')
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
  let pointerPulseSeq = 0
  let pointerDotTimer: ReturnType<typeof setTimeout> | undefined
  const pointerPulseTimers = new Set<ReturnType<typeof setTimeout>>()
  let annotationSeq = 0
  const annotationHoldTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const annotationRemoveTimers = new Map<string, ReturnType<typeof setTimeout>>()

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
  const hasLocalActiveMedia = computed(
    () => cameraOn.value || screenOn.value || micOn.value || explicitAudioOnly.value,
  )
  const hasLocalCapture = computed(() => hasLocalActiveMedia.value)
  const activePeer = computed(() => (activeRoomId.value ? peers.value[activeRoomId.value] ?? null : null))
  const activePeerState = computed(() => peerStateFor(activeRoomId.value))
  const hasPeerActiveMedia = computed(() => peerHasActiveMedia(activePeerState.value))
  const engaged = computed(
    () => !!activeRoomId.value && (hasLocalActiveMedia.value || (watching.value && hasPeerActiveMedia.value)),
  )
  const surfaceVisible = computed(() => !!activeRoomId.value && surfaces.value.includes(activeRoomId.value))
  const showFloatingPip = computed(
    () =>
      !!activeRoomId.value &&
      (hasLocalActiveMedia.value || (watching.value && hasPeerActiveMedia.value)) &&
      (!surfaceVisible.value || layoutMode.value === 'corner' || (stageFloating.value && !!screenOwner.value)),
  )
  const nativeWindowFullscreenSupported = computed(
    () => canSetNativeWindowFullscreen() && nativeWindowFullscreenCap.value === true,
  )
  const nativeFloatingPipSupported = computed(
    () => canUseNativeFloatingPip() && nativeFloatingPipCap.value === true,
  )
  const nativeFloatingPipActive = computed(
    () => showFloatingPip.value && nativeFloatingPipSupported.value,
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
  /** 共享屏幕态的主画面：请求的画面已不可用（对方关摄像头 / 自己关摄像头）时自动回落共享屏幕。 */
  const stageFocus = computed<StageFocus>(() => {
    const requested = stageFocusRequest.value
    if (requested === 'peer-camera' && peerCameraVisible.value) return 'peer-camera'
    if (requested === 'my-camera' && cameraOn.value) return 'my-camera'
    return 'screen'
  })
  const transportMode = computed<DirectMediaTransportMode>(() => {
    const state = activeRoomId.value ? roomStates.value[activeRoomId.value] : undefined
    return state?.transportMode === 'livekit' ? 'livekit' : 'p2p'
  })
  /** 与远端连接解耦的界面阶段。 */
  const linkPhase = computed<DirectMediaLinkPhase>(() => {
    if (!engaged.value) return 'idle'
    const diag = diagnostics.value
    if (transportMode.value === 'livekit' || diag.transportMode === 'livekit') {
      switch (connection.value) {
        case 'idle':
          return 'waiting-peer'
        case 'connected':
          return 'connected'
        case 'reconnecting':
          return 'reconnecting'
        case 'failed':
          return 'failed'
        default:
          return 'connecting'
      }
    }
    switch (connection.value) {
      case 'idle':
        return 'waiting-peer'
      case 'connected':
        return 'connected'
      case 'reconnecting':
        return diag.iceFailed ? 'nat-failed' : 'reconnecting'
      case 'failed':
        return diag.iceFailed ? 'nat-failed' : 'failed'
      default:
        if (diag.iceFailed) return 'nat-failed'
        return diag.phase === 'signaling' ? 'signaling' : 'ice'
    }
  })
  const nativeFloatingPipCoreState = computed<Omit<DirectMediaPipState, 'epoch'>>(() => {
    const peerName = activePeer.value?.name ?? '对方'
    const pipTitle = buildDirectMediaPipTitle({
      peerName,
      screenOwner: screenOwner.value,
      screenOn: screenOn.value,
      cameraOn: cameraOn.value,
      micOn: micOn.value,
      explicitAudioOnly: explicitAudioOnly.value,
    })
    const workspace = !!screenOwner.value
    let mainSource = ''
    let thumbSource = ''
    if (workspace) {
      const screenSrc = screenOwner.value === 'me' ? 'local-screen' : 'remote-screen'
      if (stageFocus.value === 'peer-camera') {
        mainSource = 'remote-camera'
        thumbSource = screenSrc
      } else if (stageFocus.value === 'my-camera') {
        mainSource = 'local-camera'
        thumbSource = screenSrc
      } else {
        mainSource = screenSrc
        thumbSource = peerCameraVisible.value ? 'remote-camera' : cameraOn.value ? 'local-camera' : ''
      }
    } else {
      if (peerCameraVisible.value && cameraOn.value) {
        mainSource = focusMine.value ? 'local-camera' : 'remote-camera'
        thumbSource = focusMine.value ? 'remote-camera' : 'local-camera'
      } else if (peerCameraVisible.value) {
        mainSource = 'remote-camera'
      } else if (cameraOn.value) {
        mainSource = 'local-camera'
      }
    }
    const thumbSwappable =
      !!thumbSource && (workspace || (peerCameraVisible.value && cameraOn.value))
    const currentLinkPhase = linkPhase.value
    const currentConnectionError = directMediaLinkError(currentLinkPhase, connectionError.value)
    return {
      visible: nativeFloatingPipActive.value,
      title: pipTitle,
      placeholder:
        mainSource === 'local-screen'
          ? localScreenReady.value
            ? '本地预览 · 实时'
            : '正在获取屏幕画面…'
          : explicitAudioOnly.value && !mainSource
            ? '语音通话中'
            : currentConnectionError ?? '等待画面…',
      dockLabel: workspace ? '还原停靠' : surfaceVisible.value ? '停靠回顶栏' : '返回私聊',
      stopLabel: workspace ? (screenOwner.value === 'me' ? '停止共享' : '退出观看') : '全部停止',
      quality: quality.value.level,
      mainSource,
      thumbSource,
      screenOn: screenOn.value,
      micOn: micOn.value,
      cameraOn: cameraOn.value,
      canFullscreen: workspace,
      hasThumb: !!thumbSource,
      mainMirrored: mainSource === 'local-camera',
      thumbMirrored: thumbSource === 'local-camera',
      mainSwappable: workspace && stageFocus.value !== 'screen',
      thumbSwappable,
      minimized: pipMinimized.value,
      scope: pipScope.value,
      mutedSpeechHint: mutedSpeechHint.value,
      peerInitial: peerName.slice(0, 1),
      connectionState: currentLinkPhase,
      ...(currentConnectionError ? { connectionError: currentConnectionError } : {}),
    }
  })
  const nativeFloatingPipState = computed<DirectMediaPipState>(() => ({
    ...nativeFloatingPipCoreState.value,
    epoch: pipSyncEpoch.value,
  }))
  /** 麦克风尚未授权：列表为空不代表没有硬件，不能据此禁用「开麦」。 */
  const microphoneNeedsPermission = computed(
    () =>
      microphoneAccess.value !== 'granted' &&
      !micTrack.value &&
      (!devices.value.microphones.length || devices.value.revealed?.microphone === false),
  )

  function participantsFor(roomId: string): DirectMediaParticipant[] {
    return roomId ? roomStates.value[roomId]?.participants ?? [] : []
  }

  function hasRemoteLiveStream(): boolean {
    return (
      (!!remoteCamera.value && !hasEndedStream(remoteCamera.value)) ||
      (!!remoteScreen.value && !hasEndedStream(remoteScreen.value)) ||
      (!!remoteAudio.value && !hasEndedStream(remoteAudio.value))
    )
  }

  function peerHasActiveMedia(state: DirectMediaParticipant | null): boolean {
    return !!state && (state.cameraOn || state.screenOn || state.audioOn)
  }

  function peerStateFor(roomId: string): DirectMediaParticipant | null {
    if (!roomId) return null
    const peer = peers.value[roomId]
    const me = myId()
    const all = peer
      ? participantsFor(roomId).filter((item) => item.memberId === peer.memberId)
      : participantsFor(roomId).filter((item) => item.memberId && item.memberId !== me)
    return all.find((item) => item.cameraOn || item.screenOn || item.audioOn || item.watching) ?? all[0] ?? null
  }

  function selfStateFor(roomId: string): DirectMediaParticipant | null {
    return participantsFor(roomId).find((item) => item.memberId === myId() && item.sessionId === sessionId.value) ?? null
  }

  function isActiveRoom(roomId: string) {
    return !!roomId && activeRoomId.value === roomId && engaged.value
  }

  /** 顶栏非对称提示：对方开启（语音 / 视频 / 共享屏幕）、而本端尚未观看/加入时展示柔和胶囊。 */
  function peerInvite(roomId: string): {
    audio: boolean
    camera: boolean
    screen: boolean
    mode: DirectCallMode | null
    callId: string | null
    startedAt: number | null
  } {
    const roomState = roomId ? roomStates.value[roomId] : undefined
    const state = peerStateFor(roomId)
    if (!state) {
      return {
        audio: false,
        camera: false,
        screen: false,
        mode: null,
        callId: roomState?.callId ?? null,
        startedAt: roomState?.startedAt ?? null,
      }
    }
    const viewing = isActiveRoom(roomId) && watching.value
    const screen = state.screenOn && !viewing
    const camera = state.cameraOn && !viewing
    const audio = state.audioOn && !state.cameraOn && !state.screenOn && !viewing
    const mode: DirectCallMode | null = screen ? 'screen' : camera ? 'video' : audio ? 'audio' : null
    return {
      audio,
      camera,
      screen,
      mode,
      callId: roomState?.callId ?? null,
      startedAt: roomState?.startedAt ?? null,
    }
  }

  /** 房间实时通话模式（用于左侧会话列表低噪微标：共享中 > 视频中 > 语音中）。 */
  function roomLiveCallMode(roomId: string): DirectCallMode | null {
    if (!roomId) return null
    const list = participantsFor(roomId)
    const activeHere = isActiveRoom(roomId)
    if ((activeHere && screenOn.value) || list.some((p) => p.screenOn)) return 'screen'
    if ((activeHere && cameraOn.value) || list.some((p) => p.cameraOn)) return 'video'
    if ((activeHere && (micOn.value || explicitAudioOnly.value)) || list.some((p) => p.audioOn)) return 'audio'
    return null
  }

  function roomCallMeta(roomId: string): {
    callId: string | null
    startedAt: number | null
    mode: DirectCallMode | null
    peerActive: boolean
    joined: boolean
  } {
    const state = roomId ? roomStates.value[roomId] : undefined
    const peer = peerStateFor(roomId)
    return {
      callId: state?.callId ?? null,
      startedAt: state?.startedAt ?? null,
      mode: roomLiveCallMode(roomId),
      peerActive: peerHasActiveMedia(peer),
      joined: isActiveRoom(roomId) && (hasLocalActiveMedia.value || watching.value),
    }
  }

  /* ================= 服务端状态 ================= */
  function applyState(roomId: string, state: DirectMediaState, fromEvent = false) {
    const previous = roomStates.value[roomId]
    const resolvedTransportMode = state.transportMode ?? previous?.transportMode ?? 'p2p'
    const nextIceServers = state.iceServers.length ? state.iceServers : previous?.iceServers ?? []
    const normalized: DirectMediaState = {
      roomId,
      participants: state.participants,
      iceServers: nextIceServers,
      transportMode: resolvedTransportMode,
      callId: state.callId ?? null,
      startedAt: state.startedAt ?? null,
    }
    if (
      !fromEvent &&
      previous &&
      previous.transportMode === normalized.transportMode &&
      previous.callId === normalized.callId &&
      previous.startedAt === normalized.startedAt &&
      JSON.stringify(previous.participants) === JSON.stringify(normalized.participants) &&
      JSON.stringify(previous.iceServers) === JSON.stringify(normalized.iceServers)
    ) {
      return
    }
    roomStates.value = {
      ...roomStates.value,
      [roomId]: normalized,
    }
    if (fromEvent) {
      lastStateEvent.value = { seq: ++stateEventSeq, roomId, state: normalized }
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
    if (!roomId) return
    const peer = peerStateFor(roomId)
    const self = selfStateFor(roomId)
    // 双端均无活跃媒体：自动清理全部残留观看/悬浮态、关闭空闲连接并停止轮询。
    if (!hasLocalActiveMedia.value && !peerHasActiveMedia(peer)) {
      if (
        watching.value ||
        stageFloating.value ||
        layoutMode.value !== 'docked' ||
        !!engine ||
        heartbeat !== undefined ||
        signalTimer !== undefined ||
        signalCursor !== null ||
        !!micTrack.value
      ) {
        void stopAll('peer-ended')
      } else if (!picker.value.open && !busy.value) {
        activeRoomId.value = ''
      }
      return
    }
    if (!engaged.value) return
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
    syncEngine()
  }

  /* ================= 引擎 ================= */
  function peerEngaged(state: DirectMediaParticipant | null) {
    return !!state && !!state.sessionId && (state.cameraOn || state.screenOn || state.audioOn || state.watching)
  }

  function closeEngine(sendBye = false) {
    liveKitLoadSeq += 1
    liveKitLoadingRoomId = ''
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
    connectionError.value = undefined
    quality.value = { level: 'good', rttMs: null, lossPct: null, fps: null }
    diagnostics.value = emptyDiagnostics()
    audioBlocked.value = false
    clearPointerVisuals()
    clearAnnotationVisuals()
    pointerEnabled.value = false
    annotationTool.value = 'none'
  }

  function syncEngine() {
    const roomId = activeRoomId.value
    const peer = activePeer.value
    const state = peerStateFor(roomId)
    if (!engaged.value || !peer || !state || !peerEngaged(state)) {
      if (engine) closeEngine()
      return
    }
    if (transportMode.value === 'livekit') {
      if ((isLiveKitTransport(engine) && engineTarget === roomId) || liveKitLoadingRoomId === roomId) return
      void createLiveKitTransport(roomId)
      return
    }
    if (engine && !isLiveKitTransport(engine) && engineTarget === state.sessionId) return
    createEngine(roomId, peer, state.sessionId)
  }

  async function createLiveKitTransport(roomId: string) {
    if (engine) closeEngine()
    const seq = ++liveKitLoadSeq
    liveKitLoadingRoomId = roomId
    connection.value = 'connecting'
    connectionError.value = undefined
    diagnostics.value = {
      ...emptyDiagnostics(),
      transportMode: 'livekit',
      roomState: 'connecting',
    }
    let LiveKitTransportCtor: typeof import('@/utils/liveKitMediaTransport').LiveKitMediaTransport
    try {
      const mod = await import('@/utils/liveKitMediaTransport')
      LiveKitTransportCtor = mod.LiveKitMediaTransport
    } catch {
      if (liveKitLoadSeq !== seq) return
      liveKitLoadingRoomId = ''
      connection.value = 'failed'
      connectionError.value = clampDirectMediaConnectionError('媒体传输模块加载失败，请重试')
      return
    }
    if (
      liveKitLoadSeq !== seq ||
      !engaged.value ||
      activeRoomId.value !== roomId ||
      transportMode.value !== 'livekit'
    ) {
      if (liveKitLoadingRoomId === roomId) liveKitLoadingRoomId = ''
      return
    }
    liveKitLoadingRoomId = ''
    const created = new LiveKitTransportCtor({
      myMemberId: myId(),
      fetchToken: () => requestLiveKitToken(roomId),
      onRemoteStreams(streams) {
        if (engine !== created) return
        remoteCamera.value = streams.camera ?? null
        remoteScreen.value = streams.screen ?? null
        remoteAudio.value = streams.audio ?? null
        voice.attach('remote', remoteAudio.value)
      },
      onStatus(status) {
        if (engine !== created) return
        connection.value = status
        if (status === 'connected' || status === 'reconnecting' || status === 'connecting' || status === 'idle') {
          connectionError.value = undefined
        }
      },
      onQuality(value) {
        if (engine === created) quality.value = value
      },
      onDiagnostics(value) {
        if (engine === created) diagnostics.value = value
      },
      onFailureReason(reason) {
        if (engine === created) connectionError.value = clampDirectMediaConnectionError(reason)
      },
    })
    engine = markRaw(created)
    engineTarget = roomId
    engineCid = ''
    connection.value = 'connecting'
    connectionError.value = undefined
    diagnostics.value = created.diagnostics
    created.pointer.onMessage((payload) => {
      if (engine === created) receivePointerEvent(payload)
    })
    created.annotation.onMessage((payload) => {
      if (engine === created) receiveAnnotationEvent(payload)
    })
    if (screenPreset.value !== 'detail') void created.setScreenPreset(screenPreset.value)
    if (cameraTrack.value) void created.setLocalTrack('camera', cameraTrack.value)
    if (screenTrack.value) void created.setLocalTrack('screen', screenTrack.value)
    if (micTrack.value && micOn.value) void created.setLocalTrack('audio', micTrack.value)
  }

  function clearPointerVisuals() {
    if (pointerDotTimer !== undefined) {
      clearTimeout(pointerDotTimer)
      pointerDotTimer = undefined
    }
    for (const timer of pointerPulseTimers) clearTimeout(timer)
    pointerPulseTimers.clear()
    remotePointerDot.value = null
    pointerPulses.value = []
  }

  function applyPointerVisual(payload: DirectMediaPointerPayload) {
    if (payload.kind === 'clear') {
      if (pointerDotTimer !== undefined) {
        clearTimeout(pointerDotTimer)
        pointerDotTimer = undefined
      }
      remotePointerDot.value = null
      return
    }
    remotePointerDot.value = {
      x: payload.x,
      y: payload.y,
      senderName: payload.senderName,
      ts: payload.ts,
    }
    if (pointerDotTimer !== undefined) clearTimeout(pointerDotTimer)
    pointerDotTimer = setTimeout(() => {
      pointerDotTimer = undefined
      remotePointerDot.value = null
    }, POINTER_DOT_IDLE_MS)

    if (payload.kind === 'pulse') {
      const id = ++pointerPulseSeq
      pointerPulses.value = [
        ...pointerPulses.value.slice(-5),
        { id, x: payload.x, y: payload.y, senderName: payload.senderName, ts: payload.ts },
      ]
      const timer = setTimeout(() => {
        pointerPulseTimers.delete(timer)
        pointerPulses.value = pointerPulses.value.filter((item) => item.id !== id)
      }, POINTER_PULSE_LIFETIME_MS)
      pointerPulseTimers.add(timer)
    }
  }

  function receivePointerEvent(payload: DirectMediaPointerPayload) {
    if (screenOwner.value === 'me' && !allowRemotePointer.value) return
    applyPointerVisual(payload)
  }

  function sendPointerEvent(kind: DirectMediaPointerKind, x: number, y: number) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    const nx = Math.max(0, Math.min(1, x))
    const ny = Math.max(0, Math.min(1, y))
    const senderName = (session.account?.member.name || '我').trim().slice(0, 16)
    const ts = Date.now()
    if (isLiveKitTransport(engine)) {
      void engine.pointer.send(kind, nx, ny, senderName, ts)
    }
    applyPointerVisual({ v: 1, kind, x: nx, y: ny, senderName, ts })
  }

  function setPointerEnabled(enabled: boolean) {
    const next = Boolean(enabled)
    if (pointerEnabled.value === next) return
    pointerEnabled.value = next
    if (next) {
      annotationTool.value = 'none'
    } else {
      sendPointerEvent('clear', 0, 0)
    }
  }

  function togglePointerEnabled() {
    setPointerEnabled(!pointerEnabled.value)
  }

  function clearAnnotationTimersFor(id: string) {
    const hold = annotationHoldTimers.get(id)
    if (hold !== undefined) {
      clearTimeout(hold)
      annotationHoldTimers.delete(id)
    }
    const remove = annotationRemoveTimers.get(id)
    if (remove !== undefined) {
      clearTimeout(remove)
      annotationRemoveTimers.delete(id)
    }
  }

  function clearAnnotationVisuals() {
    for (const timer of annotationHoldTimers.values()) clearTimeout(timer)
    for (const timer of annotationRemoveTimers.values()) clearTimeout(timer)
    annotationHoldTimers.clear()
    annotationRemoveTimers.clear()
    annotations.value = []
  }

  function applyAnnotationVisual(payload: DirectMediaAnnotationPayload) {
    if (payload.kind === 'clear') {
      clearAnnotationVisuals()
      return
    }
    if (payload.kind === 'rect' && payload.points.length !== 2) return
    if (payload.kind === 'stroke' && payload.points.length < 2) return

    clearAnnotationTimersFor(payload.id)
    const item: ScreenAnnotationItem = {
      id: payload.id,
      kind: payload.kind,
      color: payload.color,
      points: payload.points.map(([x, y]) => [clampNorm(x), clampNorm(y)]),
      senderName: payload.senderName,
      ts: payload.ts,
      fading: false,
    }
    const existing = annotations.value.filter((entry) => entry.id !== payload.id)
    while (existing.length >= ANNOTATION_MAX_ITEMS) {
      const evicted = existing.shift()
      if (evicted) clearAnnotationTimersFor(evicted.id)
    }
    annotations.value = [...existing, item]

    const holdTimer = setTimeout(() => {
      annotationHoldTimers.delete(payload.id)
      annotations.value = annotations.value.map((entry) =>
        entry.id === payload.id ? { ...entry, fading: true } : entry,
      )
    }, ANNOTATION_HOLD_MS)
    annotationHoldTimers.set(payload.id, holdTimer)

    const removeTimer = setTimeout(() => {
      annotationRemoveTimers.delete(payload.id)
      annotations.value = annotations.value.filter((entry) => entry.id !== payload.id)
    }, ANNOTATION_LIFETIME_MS)
    annotationRemoveTimers.set(payload.id, removeTimer)
  }

  function receiveAnnotationEvent(payload: DirectMediaAnnotationPayload) {
    if (screenOwner.value === 'me' && !allowRemotePointer.value) return
    applyAnnotationVisual(payload)
  }

  function sendAnnotation(
    kind: 'stroke' | 'rect',
    points: ReadonlyArray<DirectMediaAnnotationPoint>,
    color: DirectMediaAnnotationColor = annotationColor.value,
  ): DirectMediaAnnotationPayload | null {
    const normalized =
      kind === 'rect'
        ? points.length >= 2
          ? decimateLocalPoints([points[0]!, points[points.length - 1]!], 2)
          : []
        : decimateLocalPoints(points, ANNOTATION_MAX_POINTS)
    if (kind === 'rect' && normalized.length !== 2) return null
    if (kind === 'stroke' && normalized.length < 2) return null

    const id = `ann-${++annotationSeq}-${Date.now().toString(36)}`
    const senderName = (session.account?.member.name || '我').trim().slice(0, 16)
    const ts = Date.now()
    const payload: DirectMediaAnnotationPayload = {
      v: 1,
      id,
      kind,
      color,
      points: normalized,
      senderName,
      ts,
    }
    if (isLiveKitTransport(engine)) {
      void engine.annotation.send(payload)
    }
    applyAnnotationVisual(payload)
    return payload
  }

  function clearAnnotations(broadcast = true) {
    clearAnnotationVisuals()
    if (broadcast && isLiveKitTransport(engine)) {
      const senderName = (session.account?.member.name || '我').trim().slice(0, 16)
      void engine.annotation.send({
        id: `clear-${++annotationSeq}-${Date.now().toString(36)}`,
        kind: 'clear',
        color: annotationColor.value,
        points: [],
        senderName,
        ts: Date.now(),
      })
    }
  }

  function setAnnotationTool(tool: AnnotationTool) {
    if (annotationTool.value === tool) return
    annotationTool.value = tool
    if (tool !== 'none' && pointerEnabled.value) {
      setPointerEnabled(false)
    }
  }

  function toggleAnnotationTool(tool: 'stroke' | 'rect') {
    setAnnotationTool(annotationTool.value === tool ? 'none' : tool)
  }

  function setAnnotationColor(color: DirectMediaAnnotationColor) {
    annotationColor.value = color
  }

  function setAllowRemotePointer(allow: boolean) {
    const next = Boolean(allow)
    allowRemotePointer.value = next
    if (!next) {
      clearPointerVisuals()
      clearAnnotationVisuals()
    }
  }

  function toggleAllowRemotePointer() {
    setAllowRemotePointer(!allowRemotePointer.value)
  }

  async function setScreenPreset(preset: DirectMediaScreenPreset): Promise<boolean> {
    screenPreset.value = preset
    applyTrackContentHint(screenTrack.value, 'screen', SCREEN_PRESET_CONFIG[preset].contentHint)
    if (engine) {
      return engine.setScreenPreset(preset)
    }
    return false
  }

  function getRemoteControlChannel(): RemoteControlChannel | null {
    return isLiveKitTransport(engine) ? engine.remoteControl : null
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
      onDiagnostics(value) {
        if (engine === created) diagnostics.value = value
      },
      onReaction(emoji) {
        spawnReaction(emoji, 'peer')
      },
    })
    engine = markRaw(created)
    engineTarget = peerSessionId
    engineCid = cid
    connection.value = 'connecting'
    diagnostics.value = created.diagnostics
    boostSignalPolling()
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
    // 刚发出 offer / answer / ice：对方的应答即将到达，短时间内加快补拉。
    if (kind !== 'reaction') boostSignalPolling()
  }

  /* ================= 信令信箱补拉（SSE 不可达时的主通道） ================= */
  // Mac 原生协议（tauri: / waochat:）完全不连 SSE，缓冲代理也可能吞掉 SSE：
  // 开启/观看期间始终补拉 `/media/signals`，按 seq 与 SSE 去重，离开即停。
  function rememberSignal(seq: number | undefined): boolean {
    if (seq === undefined) return true
    if (seenSignals.has(seq)) return false
    seenSignals.add(seq)
    if (seenSignals.size > SEEN_SIGNAL_LIMIT) {
      const oldest = seenSignals.values().next().value
      if (oldest !== undefined) seenSignals.delete(oldest)
    }
    return true
  }

  function adoptSignalCursor(state: DirectMediaState | null | undefined) {
    if (signalCursor !== null || !engaged.value || typeof state?.signalCursor !== 'number') return
    signalCursor = state.signalCursor
    scheduleSignalPoll(0)
  }

  function scheduleSignalPoll(delay?: number) {
    if (!engaged.value || !activeRoomId.value || signalCursor === null || signalTimer !== undefined) return
    const fast = connection.value !== 'connected' || Date.now() < signalBoostUntil
    signalTimer = setTimeout(() => {
      signalTimer = undefined
      void pollSignals()
    }, delay ?? (fast ? SIGNAL_POLL_FAST_MS : SIGNAL_POLL_IDLE_MS))
  }

  function boostSignalPolling() {
    signalBoostUntil = Date.now() + SIGNAL_BOOST_MS
    if (signalTimer !== undefined && !signalPolling) {
      clearTimeout(signalTimer)
      signalTimer = undefined
      scheduleSignalPoll()
    }
  }

  async function pollSignals() {
    const roomId = activeRoomId.value
    const after = signalCursor
    if (!engaged.value || !roomId || after === null || signalPolling) return
    signalPolling = true
    try {
      const inbox = await readDirectMediaSignals(roomId, after)
      if (roomId !== activeRoomId.value || signalCursor === null) return
      signalCursor = Math.max(signalCursor, inbox.cursor)
      const events = [...inbox.events].sort(
        (a, b) => (directMediaEventSeq(a) ?? 0) - (directMediaEventSeq(b) ?? 0),
      )
      for (const event of events) handleEvent(event)
      if (inbox.state && roomId === activeRoomId.value && (engaged.value || watching.value)) {
        applyState(roomId, inbox.state)
      }
    } catch {
      /* 补拉失败下一拍重试；403 / 404 由心跳统一处理。 */
    } finally {
      signalPolling = false
      scheduleSignalPoll()
    }
  }

  function stopSignalPolling() {
    if (signalTimer !== undefined) clearTimeout(signalTimer)
    signalTimer = undefined
    signalCursor = null
    signalBoostUntil = 0
    seenSignals.clear()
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
      if (state) {
        applyState(roomId, state)
        if (engaged.value) adoptSignalCursor(state)
      }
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
      if (!engaged.value) {
        stopHeartbeat()
        return
      }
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

  let pollWindowBlurred = false
  function refreshPolledRooms() {
    const rooms = new Set([...surfaces.value, activeRoomId.value].filter(Boolean))
    for (const roomId of rooms) void refreshRoomState(roomId)
  }
  function onPollBlur() {
    pollWindowBlurred = true
  }
  function onPollFocus() {
    pollWindowBlurred = false
    if ((typeof document === 'undefined' || !document.hidden) && surfaces.value.length > 0) {
      refreshPolledRooms()
    }
  }
  function syncPolling() {
    const needed = isNativeChatProtocol() && (surfaces.value.length > 0 || engaged.value)
    if (needed && poller === undefined) {
      if (typeof window !== 'undefined') {
        window.addEventListener('blur', onPollBlur)
        window.addEventListener('focus', onPollFocus)
      }
      poller = setInterval(() => {
        if (!engaged.value && ((typeof document !== 'undefined' && document.hidden) || pollWindowBlurred)) return
        refreshPolledRooms()
      }, DIRECT_MEDIA_POLL_MS)
    } else if (!needed && poller !== undefined) {
      clearInterval(poller)
      poller = undefined
      pollWindowBlurred = false
      if (typeof window !== 'undefined') {
        window.removeEventListener('blur', onPollBlur)
        window.removeEventListener('focus', onPollFocus)
      }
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
      (kind === 'denied' || kind === 'no-frame') && canOpenPrivacySettings() ? device : undefined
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
    scheduleSignalPoll()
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
      explicitAudioOnly.value = false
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
      if (!engaged.value) await stopAll('user')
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
    companionFocus.value = null
    await engine?.setLocalTrack('camera', null)
    stopTrack(track)
    const hasRemoteActive =
      peerHasActiveMedia(peerStateFor(activeRoomId.value)) || hasRemoteLiveStream()
    // 仅纯单人本地摄像头预览（无远端活跃媒体/轨道且本端未开麦、未共享屏幕）时顺畅退出预览态；
    // 任何通话活跃态下关闭摄像头只取消发布本地摄像头轨，绝不触发 stopAll() 断话。
    if (!hasLocalActiveMedia.value && !hasRemoteActive) {
      await stopAll('user')
      return
    }
    await pushPresence().catch(() => undefined)
  }

  /* ================= 显式纯语音通话与麦克风（默认静音，显式开麦） ================= */
  async function startAudioCall(roomId: string, peer?: DirectMediaPeer) {
    if (busy.value) return
    if (explicitAudioOnly.value && activeRoomId.value === roomId) {
      if (!micOn.value) await toggleMicrophone()
      return
    }
    const media = mediaDevices()
    if (!media?.getUserMedia) {
      setNotice('unsupported', 'microphone')
      return
    }
    busy.value = 'microphone'
    let track: MediaStreamTrack | null = null
    try {
      if (!(await prepareRoom(roomId, peer))) return
      track = await acquireMicrophoneTrack(media, selectedDevices.value.microphone || undefined)
      if (activeRoomId.value !== roomId) {
        stopTrack(track)
        return
      }
      bindMicTrack(track)
      micOn.value = true
      watching.value = true
      explicitAudioOnly.value = !cameraOn.value && !screenOn.value
      microphoneAccess.value = 'granted'
      notice.value = null
      await pushPresence().catch(() => undefined)
      await pushLocalTrack('audio', track)
      afterCaptureChange()
      void refreshDevices()
    } catch (error) {
      stopTrack(track)
      const kind = classifyMediaError(error)
      if (kind === 'denied') microphoneAccess.value = 'denied'
      setNotice(kind, 'microphone')
      if (!engaged.value) await stopAll('user')
    } finally {
      busy.value = ''
    }
  }

  async function toggleMicrophone(roomId?: string, peer?: DirectMediaPeer) {
    if (busy.value) return
    if (!activeRoomId.value && roomId) {
      await startAudioCall(roomId, peer)
      return
    }
    if (micOn.value) {
      micOn.value = false
      await engine?.replaceTrack('audio', null)
      if (!hasLocalActiveMedia.value && !peerHasActiveMedia(peerStateFor(activeRoomId.value))) {
        await stopAll('user')
        return
      }
      await pushPresence().catch(() => undefined)
      return
    }
    if (micTrack.value) {
      micOn.value = true
      mutedSpeechHint.value = false
      if (!cameraOn.value && !screenOn.value && !peerHasActiveMedia(peerStateFor(activeRoomId.value))) {
        explicitAudioOnly.value = true
        watching.value = true
      }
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
      if (!cameraOn.value && !screenOn.value && !peerHasActiveMedia(peerStateFor(activeRoomId.value))) {
        explicitAudioOnly.value = true
        watching.value = true
      }
      microphoneAccess.value = 'granted'
      await pushLocalTrack('audio', track)
      await pushPresence().catch(() => undefined)
      afterCaptureChange()
      // 授权后 WebKit 才暴露真实麦克风列表：立即刷新设备弹窗。
      void refreshDevices()
    } catch (error) {
      const kind = classifyMediaError(error)
      if (kind === 'denied') microphoneAccess.value = 'denied'
      setNotice(kind, 'microphone')
    } finally {
      busy.value = ''
    }
  }

  /**
   * 一键「授权并检测麦克风」：只为拿到权限与真实设备列表，静音态下探测后立即停止探测轨，
   * 绝不偷偷开麦；已有麦克风轨时只刷新列表。
   */
  async function authorizeMicrophone(): Promise<boolean> {
    const media = mediaDevices()
    if (!media?.getUserMedia) {
      setNotice('unsupported', 'microphone')
      return false
    }
    if (micTrack.value) {
      await refreshDevices()
      return true
    }
    try {
      const probe = await media.getUserMedia({ audio: true, video: false })
      for (const track of probe.getTracks()) stopTrack(track)
      microphoneAccess.value = 'granted'
      await refreshDevices()
      return true
    } catch (error) {
      const kind = classifyMediaError(error)
      if (kind === 'denied') microphoneAccess.value = 'denied'
      setNotice(kind, 'microphone')
      await refreshDevices()
      return false
    }
  }

  /** 读取麦克风授权状态：Mac 桥接 microphonePermission 优先，其次 Permissions API。 */
  async function refreshMicrophoneAccess() {
    try {
      const caps = await readDirectMediaCapabilities()
      const native = caps.microphonePermission
      if (native) {
        microphoneAccess.value =
          native === 'granted' ? 'granted' : native === 'denied' || native === 'restricted' ? 'denied' : 'prompt'
        return
      }
    } catch {
      /* 桥接不可用 */
    }
    try {
      const permissions = typeof navigator === 'undefined' ? undefined : navigator.permissions
      if (!permissions?.query) return
      const status = await permissions.query({ name: 'microphone' as PermissionName })
      microphoneAccess.value = status.state === 'granted' ? 'granted' : status.state === 'denied' ? 'denied' : 'prompt'
    } catch {
      /* 个别内核不支持查询 microphone 权限 */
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
        capture = await startNativeScreenCapture(source, {
          onFirstFrame: () => {
            if (nativeCapture === capture) localScreenReady.value = true
          },
        })
      } catch (error) {
        const kind = classifyMediaError(error)
        picker.value = { ...picker.value, error: kind === 'denied' ? 'denied' : kind === 'no-frame' ? 'no-frame' : 'failed' }
        return
      }
      picker.value = { open: false, loading: false, error: '', sources: [], roomId: '', forceTakeover: false }
      nativeCapture = capture
      if (capture.bridge.hasFrame) localScreenReady.value = true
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
    // 浏览器 getDisplayMedia 轨天然带帧；Mac 原生轨等首帧回调。
    if (!nativeCapture || nativeCapture.track !== track) localScreenReady.value = true
    screenSourceLabel.value = label
    screenOn.value = true
    explicitAudioOnly.value = false
    watching.value = true
    screenStartedAt = Date.now()
    screenPresenceConfirmed = false
    stageZoom.value = 100
    stagePan.value = { x: 0, y: 0 }
    // Mac 原生悬浮窗明确支持时，本端启动屏幕共享自动切出为独立置顶悬浮窗（不污染 layoutMode，停屏后摄像头可自然回到停靠栏）。
    if (canUseNativeFloatingPip()) {
      await ensureNativeCapabilities()
      if (nativeFloatingPipCap.value === true && screenOn.value) {
        stageFullscreen.value = false
        stageFloating.value = true
      }
    }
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
          if (!hasLocalActiveMedia.value && !peerHasActiveMedia(peerStateFor(roomId))) {
            await stopAll('user')
          } else {
            afterCaptureChange()
          }
          return
        }
      } else {
        await releaseScreen()
        if (!hasLocalActiveMedia.value && !peerHasActiveMedia(peerStateFor(roomId))) {
          await stopAll('user')
        } else {
          await pushPresence().catch(() => undefined)
          afterCaptureChange()
        }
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
    localScreenReady.value = false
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
    clearPointerVisuals()
    pointerEnabled.value = false
    screenPreset.value = 'detail'
    await releaseScreen()
    const hasRemoteActive =
      peerHasActiveMedia(peerStateFor(activeRoomId.value)) || hasRemoteLiveStream()
    if (!hasLocalActiveMedia.value && !hasRemoteActive) {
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
      if (!hasLocalActiveMedia.value && !peerHasActiveMedia(peerStateFor(roomId))) {
        await refreshRoomState(roomId)
      }
      if (!hasLocalActiveMedia.value && !peerHasActiveMedia(peerStateFor(roomId))) {
        await stopAll('peer-ended')
        return
      }
      watching.value = true
      await pushPresence().catch(() => undefined)
      if (!hasLocalActiveMedia.value && !peerHasActiveMedia(peerStateFor(roomId))) {
        await stopAll('peer-ended')
        return
      }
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
    const wasEngaged =
      engaged.value || watching.value || !!cameraTrack.value || !!screenTrack.value || !!micTrack.value
    const hadNativePip = nativePipOpen
    stopNativePipHeartbeat()
    nativePipSyncSeq += 1
    nativePipOpen = false
    if (hadNativePip || (wasEngaged && canUseNativeFloatingPip())) {
      pipSyncEpoch.value += 1
      void closeNativeFloatingPip(pipSyncEpoch.value)
    }
    releaseLocalMedia()
    closeEngine(reason !== 'unload' && reason !== 'takeover' && wasEngaged)
    stopSignalPolling()
    voice.dispose()
    stopHeartbeat()
    if (roomId && wasEngaged && reason !== 'takeover') {
      if (reason === 'unload') sendDirectMediaOfflineKeepalive(roomId, sessionId.value)
      else postOffline(roomId)
    }
    cameraOn.value = false
    screenOn.value = false
    micOn.value = false
    explicitAudioOnly.value = false
    watching.value = false
    activeRoomId.value = ''
    screenSourceLabel.value = ''
    localScreenReady.value = false
    speaking.value = { local: false, remote: false }
    mutedSpeechHint.value = false
    if (mutedHintTimer !== undefined) clearTimeout(mutedHintTimer)
    mutedHintTimer = undefined
    stageFullscreen.value = false
    stageZoom.value = 100
    stagePan.value = { x: 0, y: 0 }
    companionFocus.value = null
    stageFocusRequest.value = 'screen'
    stageFloating.value = false
    layoutMode.value = 'docked'
    pipMinimized.value = false
    pipPosition.value = null
    pipMinimizedPosition.value = null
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
      const next = await listMediaDevices(mediaDevices())
      devices.value = next
      if (next.revealed?.microphone && next.microphones.length) microphoneAccess.value = 'granted'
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
      if (!hasLocalActiveMedia.value && !peerHasActiveMedia(peerStateFor(activeRoomId.value))) {
        await stopAll('user')
        return
      }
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
    if (stageFullscreen.value) {
      chatDrawerOpen.value = false
      stageFloating.value = false
    }
  }

  /** 共享屏幕工作区整体收进可拖拽悬浮小窗 / 还原停靠。 */
  function toggleStageFloating(value = !stageFloating.value) {
    stageFloating.value = value && !!screenOwner.value
    if (stageFloating.value) {
      stageFullscreen.value = false
      pipPosition.value = null
    }
  }

  /** 共享屏幕态主副画面互换：再次点击当前主画面即切回共享屏幕。 */
  function setStageFocus(focus: StageFocus) {
    stageFocusRequest.value = focus === stageFocus.value && focus !== 'screen' ? 'screen' : focus
    if (stageFocusRequest.value !== 'screen') {
      stageZoom.value = 100
      stagePan.value = { x: 0, y: 0 }
    }
  }

  function setAudioBlocked(value: boolean) {
    audioBlocked.value = value
  }

  function setLocalScreenReady(value: boolean) {
    if (screenOn.value) localScreenReady.value = value
  }

  function toggleChatDrawer(value = !chatDrawerOpen.value) {
    chatDrawerOpen.value = value
  }

  function toggleCompanion(value = !companionCollapsed.value) {
    companionCollapsed.value = value
  }

  function toggleFocusPeer(value = !focusPeer.value) {
    companionFocus.value = value && peerCameraVisible.value ? 'peer' : null
  }

  function toggleFocusMine(value = !focusMine.value) {
    companionFocus.value = value && cameraOn.value ? 'mine' : null
  }

  function setLayoutMode(mode: 'docked' | 'corner') {
    layoutMode.value = mode
    if (mode === 'docked') pipPosition.value = null
  }

  function setPipPosition(position: { x: number; y: number } | null) {
    pipPosition.value = position
  }

  function setPipMinimizedPosition(position: { x: number; y: number } | null) {
    pipMinimizedPosition.value = position
  }

  function setPipMinimized(value: boolean) {
    pipMinimized.value = value
  }

  function togglePipMinimized() {
    pipMinimized.value = !pipMinimized.value
  }

  function setPipScope(scope: DirectMediaPipScope) {
    pipScope.value = scope
    persistPipScope(scope)
  }

  function togglePipScope() {
    setPipScope(pipScope.value === 'wao-only' ? 'always-on-top' : 'wao-only')
  }

  function setDevicePanel(open: boolean) {
    devicePanelOpen.value = open
    if (open) {
      void refreshDevices()
      void refreshMicrophoneAccess()
    }
  }

  /* ================= 页面接入 ================= */
  /** 离页拉起浮窗前强校验本地 live tracks 与远端有效媒体流，杜绝任何僵尸/幽灵浮窗。 */
  function sanitizeMediaBeforeFloating(roomId: string): boolean {
    if (cameraTrack.value && cameraTrack.value.readyState === 'ended') {
      stopTrack(cameraTrack.value)
      cameraTrack.value = null
      localCamera.value = null
      cameraOn.value = false
    } else if (cameraOn.value && hasEndedStream(localCamera.value)) {
      localCamera.value = null
      cameraOn.value = false
    }
    if (screenTrack.value && screenTrack.value.readyState === 'ended') {
      stopTrack(screenTrack.value)
      screenTrack.value = null
      localScreen.value = null
      screenOn.value = false
      localScreenReady.value = false
    } else if (screenOn.value && hasEndedStream(localScreen.value)) {
      localScreen.value = null
      screenOn.value = false
      localScreenReady.value = false
    }
    if (micTrack.value && micTrack.value.readyState === 'ended') {
      releaseMicrophone()
      explicitAudioOnly.value = false
    } else if ((micOn.value || explicitAudioOnly.value) && hasEndedStream(localAudio.value)) {
      releaseMicrophone()
      explicitAudioOnly.value = false
    }
    const peer = peerStateFor(roomId)
    const peerActive = peerHasActiveMedia(peer) || hasRemoteLiveStream()
    return hasLocalActiveMedia.value || (watching.value && peerActive)
  }

  function attachSurface(roomId: string, peer: DirectMediaPeer) {
    if (!roomId || !peer.memberId) return
    peers.value = { ...peers.value, [roomId]: peer }
    if (!surfaces.value.includes(roomId)) surfaces.value = [...surfaces.value, roomId]
    void refreshRoomState(roomId)
    syncPolling()
  }

  function detachSurface(roomId: string) {
    surfaces.value = surfaces.value.filter((item) => item !== roomId)
    if (roomId === activeRoomId.value) {
      stageFullscreen.value = false
      if (!sanitizeMediaBeforeFloating(roomId)) {
        void stopAll('peer-ended')
        return
      }
      // 纯语音态且双方无画面：离页默认以 1 行隐私微胶囊伴随而非黑屏视频框
      if (
        (explicitAudioOnly.value || micOn.value) &&
        !cameraOn.value &&
        !screenOn.value &&
        !peerCameraVisible.value &&
        !screenOwner.value
      ) {
        pipMinimized.value = true
      }
    }
    syncPolling()
  }

  /* ================= SSE 事件 ================= */
  function handleEvent(event: DirectMediaEvent) {
    if (!session.userId) return
    // SSE 与信箱补拉双通道：同一 seq 只处理一次。
    if (!rememberSignal(directMediaEventSeq(event))) return
    if (event.event === 'state') {
      applyState(event.roomId, event.data, true)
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
    // LiveKit SFU 模式下媒体信令由 LiveKit 接管，忽略旧 P2P offer/answer/ice/bye 信令。
    if (transportMode.value === 'livekit' || isLiveKitTransport(engine)) return
    if (data.kind === 'bye') {
      if (data.fromSessionId === engineTarget) closeEngine()
      void refreshRoomState(roomId)
      return
    }
    const cid = typeof data.payload.cid === 'string' ? data.payload.cid : ''
    const staleConnection = data.kind === 'offer' && !!cid && !!peerCid && cid !== peerCid
    if (!engine || engineTarget !== data.fromSessionId || staleConnection) {
      if (data.kind !== 'offer') return
      createEngine(roomId, peer, data.fromSessionId)
    }
    if (cid && (data.kind === 'offer' || data.kind === 'answer')) peerCid = cid
    if (!isLiveKitTransport(engine)) void engine?.handleSignal(data.kind, data.payload)
  }

  /* ================= 生命周期护栏 ================= */
  function stopNativePipHeartbeat() {
    if (nativePipHeartbeat !== undefined) {
      clearInterval(nativePipHeartbeat)
      nativePipHeartbeat = undefined
    }
  }

  function handleNativePipAction(action: DirectMediaPipAction) {
    if (action === 'dock' || action === 'dock-to-chat' || action === 'fullscreen' || action === 'open-fullscreen') {
      const roomId = activeRoomId.value
      const wantFs = (action === 'fullscreen' || action === 'open-fullscreen') && !!screenOwner.value
      const needsRoute = !surfaceVisible.value && !!roomId
      stageFloating.value = false
      layoutMode.value = 'docked'
      if (needsRoute) {
        pipNavigationRequest.value = { seq: ++pipNavSeq, roomId, fullscreen: wantFs }
      } else if (wantFs) {
        toggleStageFullscreen(true)
      }
      return
    }
    if (action === 'toggle-mic') {
      void toggleMicrophone()
      return
    }
    if (action === 'toggle-camera') {
      const roomId = activeRoomId.value
      const peer = roomId ? peers.value[roomId] : undefined
      if (cameraOn.value) void stopCamera()
      else if (roomId && peer) void startCamera(roomId, peer)
      return
    }
    if (action === 'toggle-screen') {
      const roomId = activeRoomId.value
      const peer = roomId ? peers.value[roomId] : undefined
      if (screenOn.value) void stopScreenShare()
      else if (roomId && peer) void startScreenShare(roomId, peer)
      return
    }
    if (action === 'swap-focus' || action === 'swap-streams') {
      if (screenOwner.value) {
        if (stageFocus.value === 'screen') {
          if (peerCameraVisible.value) setStageFocus('peer-camera')
          else if (cameraOn.value) setStageFocus('my-camera')
        } else {
          setStageFocus('screen')
        }
      } else if (peerCameraVisible.value && cameraOn.value) {
        if (focusMine.value) toggleFocusPeer(true)
        else toggleFocusMine(true)
      }
      return
    }
    if (action === 'toggle-minimize') {
      togglePipMinimized()
      return
    }
    if (action === 'toggle-scope') {
      togglePipScope()
      return
    }
    if (action === 'retry' || action === 'retry-connection') {
      retryConnection()
      return
    }
    if (action === 'watchdog-closed') {
      nativePipOpen = false
      stopNativePipHeartbeat()
      // 降级回 DOM 浮框避免原生看门狗回收后界面状态撕裂或丢失控制入口。
      nativeFloatingPipCap.value = false
      return
    }
    if (action === 'hangup') {
      void stopAll('user')
      return
    }
    if (action === 'stop') {
      if (screenOwner.value === 'me') void stopScreenShare()
      else void stopAll('user')
    }
  }

  const unsubscribeEvents = subscribeDirectMediaEvents(handleEvent)
  const stopSystemListener = listenSystemStop((reason) => {
    if (!engaged.value && !cameraTrack.value && !screenTrack.value && !micTrack.value) return
    void stopAll(reason)
    toast(SYSTEM_STOP_TEXT[reason] ?? '已停止摄像头与共享', 'ri-video-off-line')
  })
  const stopFullscreenListener = listenNativeFullscreenChanged((fullscreen) => {
    if (!fullscreen) {
      nativeWindowFullscreenActive = false
      if (stageFullscreen.value) {
        suppressNativeFullscreenSync = true
        stageFullscreen.value = false
        suppressNativeFullscreenSync = false
      }
    }
  })
  const stopPipActionListener = listenNativeFloatingPipAction(handleNativePipAction)
  if (canSetNativeWindowFullscreen() || canUseNativeFloatingPip()) {
    void ensureNativeCapabilities()
  }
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
    screenOwner,
    (owner, previous) => {
      if (owner === previous) return
      stageFocusRequest.value = 'screen'
      if (!owner) {
        stageFloating.value = false
        stageFullscreen.value = false
      }
    },
    { flush: 'sync' },
  )

  watch(
    stageFullscreen,
    (next, previous) => {
      if (next === previous || suppressNativeFullscreenSync) return
      if (next) {
        if (nativeWindowFullscreenSupported.value) {
          nativeWindowFullscreenActive = true
          void setNativeWindowFullscreen(true)
        } else if (canSetNativeWindowFullscreen() && !nativeCapabilitiesLoaded) {
          void ensureNativeCapabilities().then(() => {
            if (stageFullscreen.value && nativeWindowFullscreenSupported.value && !nativeWindowFullscreenActive) {
              nativeWindowFullscreenActive = true
              void setNativeWindowFullscreen(true)
            }
          })
        }
      } else if (nativeWindowFullscreenActive) {
        nativeWindowFullscreenActive = false
        void setNativeWindowFullscreen(false)
      }
    },
    { flush: 'sync' },
  )

  function dispatchNativePipSync(state: DirectMediaPipState, isUpdate: boolean) {
    const seq = ++nativePipSyncSeq
    void syncNativeFloatingPip(state, isUpdate).then((ok) => {
      if (seq !== nativePipSyncSeq) return
      if (!ok && nativeFloatingPipActive.value) {
        nativePipOpen = false
        stopNativePipHeartbeat()
        // 原生浮窗拉起或更新失败：立即降级回 DOM 浮框，杜绝预览与停止共享按钮同时消失。
        nativeFloatingPipCap.value = false
      }
    })
  }

  watch(
    nativeFloatingPipCoreState,
    (core) => {
      if (core.visible) {
        const wasOpen = nativePipOpen
        if (!wasOpen) {
          nativePipOpen = true
          pipSyncEpoch.value += 1
        }
        const payload: DirectMediaPipState = { ...core, epoch: pipSyncEpoch.value }
        dispatchNativePipSync(payload, wasOpen)
        if (nativePipHeartbeat === undefined) {
          nativePipHeartbeat = setInterval(() => {
            if (!nativeFloatingPipActive.value || !nativePipOpen) {
              stopNativePipHeartbeat()
              return
            }
            dispatchNativePipSync(
              { ...nativeFloatingPipCoreState.value, epoch: pipSyncEpoch.value },
              true,
            )
          }, NATIVE_PIP_HEARTBEAT_MS)
        }
      } else if (nativePipOpen) {
        nativePipSyncSeq += 1
        nativePipOpen = false
        stopNativePipHeartbeat()
        pipSyncEpoch.value += 1
        void closeNativeFloatingPip(pipSyncEpoch.value)
      }
    },
    { flush: 'sync' },
  )

  watch(connection, () => {
    // 连接状态变化时按新节奏重排补拉（连上后放慢，断开后加快）。
    if (signalTimer !== undefined && !signalPolling) {
      clearTimeout(signalTimer)
      signalTimer = undefined
      scheduleSignalPoll()
    }
  })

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
    clearPointerVisuals()
    clearAnnotationVisuals()
    void stopAll('unload')
    stopSignalPolling()
    unsubscribeEvents()
    stopSystemListener()
    stopFullscreenListener()
    stopPipActionListener()
    stopNativePipHeartbeat()
    if (nativePipOpen) {
      nativePipOpen = false
      pipSyncEpoch.value += 1
      void closeNativeFloatingPip(pipSyncEpoch.value)
    }
    if (poller !== undefined) {
      clearInterval(poller)
      if (typeof window !== 'undefined') {
        window.removeEventListener('blur', onPollBlur)
        window.removeEventListener('focus', onPollFocus)
      }
    }
    poller = undefined
    pollWindowBlurred = false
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
    lastStateEvent,
    cameraOn,
    screenOn,
    micOn,
    explicitAudioOnly,
    watching,
    busy,
    localCamera,
    localScreen,
    localAudio,
    remoteCamera,
    remoteScreen,
    remoteAudio,
    screenSourceLabel,
    localScreenReady,
    connection,
    connectionError,
    transportMode,
    quality,
    diagnostics,
    audioBlocked,
    speaking,
    mutedSpeechHint,
    devices,
    selectedDevices,
    speakerSelectable,
    microphoneAccess,
    companionCollapsed,
    focusPeer,
    focusMine,
    companionFocus,
    stageFocus,
    stageFloating,
    layoutMode,
    pipPosition,
    pipMinimizedPosition,
    pipMinimized,
    pipScope,
    pipSyncEpoch,
    stageZoom,
    stagePan,
    stageFullscreen,
    chatDrawerOpen,
    devicePanelOpen,
    reactions,
    pointerEnabled,
    allowRemotePointer,
    remotePointerDot,
    pointerPulses,
    annotationTool,
    annotationColor,
    annotations,
    screenPreset,
    notice,
    picker,
    // 计算
    engaged,
    hasLocalActiveMedia,
    hasLocalCapture,
    hasPeerActiveMedia,
    activePeer,
    activePeerState,
    surfaceVisible,
    showFloatingPip,
    nativeWindowFullscreenSupported,
    nativeFloatingPipSupported,
    nativeFloatingPipActive,
    nativeFloatingPipState,
    pipNavigationRequest,
    screenOwner,
    stageStream,
    peerCameraVisible,
    anyCamera,
    linkPhase,
    microphoneNeedsPermission,
    // 查询
    peerStateFor,
    peerInvite,
    roomLiveCallMode,
    roomCallMeta,
    isActiveRoom,
    // 操作
    attachSurface,
    detachSurface,
    refreshRoomState,
    startCamera,
    stopCamera,
    startAudioCall,
    toggleMicrophone,
    authorizeMicrophone,
    refreshMicrophoneAccess,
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
    getRemoteControlChannel,
    setPointerEnabled,
    togglePointerEnabled,
    setAllowRemotePointer,
    toggleAllowRemotePointer,
    sendPointerEvent,
    receivePointerEvent,
    clearPointerVisuals,
    setAnnotationTool,
    toggleAnnotationTool,
    setAnnotationColor,
    sendAnnotation,
    receiveAnnotationEvent,
    clearAnnotations,
    clearAnnotationVisuals,
    setScreenPreset,
    setStageZoom,
    cycleStageZoom,
    setStagePan,
    toggleStageFullscreen,
    toggleStageFloating,
    setStageFocus,
    setAudioBlocked,
    setLocalScreenReady,
    toggleChatDrawer,
    toggleCompanion,
    toggleFocusPeer,
    toggleFocusMine,
    setLayoutMode,
    setPipPosition,
    setPipMinimizedPosition,
    setPipMinimized,
    togglePipMinimized,
    setPipScope,
    togglePipScope,
    setDevicePanel,
    clearNotice,
    runNoticeAction,
    handleEvent,
  }
})
