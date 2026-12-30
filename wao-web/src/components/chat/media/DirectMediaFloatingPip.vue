<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { toast } from '@/composables/toast'
import { pushNativeFloatingPipFrame } from '@/services/directMediaBridge'
import { useDirectMedia, type StageFocus } from '@/stores/directMedia'
import { buildDirectMediaPipTitle, type DirectMediaPipSlot } from '@/types/directMedia'
import DirectMediaLinkStatus from './DirectMediaLinkStatus.vue'
import DirectMediaReactionLayer from './DirectMediaReactionLayer.vue'
import DirectMediaSignal from './DirectMediaSignal.vue'
import DirectMediaVideo from './DirectMediaVideo.vue'
import { useStageTiles } from './stageTiles'
import './directMedia.css'

const NATIVE_PIP_MAIN_MAX = { width: 640, height: 360, intervalMs: 84 }
const NATIVE_PIP_THUMB_MAX = { width: 192, height: 108, intervalMs: 125 }
const SNAP_THRESHOLD = 20
const SNAP_MARGIN = 16

interface SlotSampler {
  timer: ReturnType<typeof setInterval> | undefined
  video: HTMLVideoElement | null
  canvas: HTMLCanvasElement | null
  ctx: CanvasRenderingContext2D | null
  inFlight: boolean
  stream: MediaStream | null
  token: number
}

const media = useDirectMedia()
const router = useRouter()
const panel = ref<HTMLElement>()
const audio = ref<HTMLAudioElement>()
const dragging = ref(false)
let drag: { pointerId: number; dx: number; dy: number } | null = null
const samplers: Record<DirectMediaPipSlot, SlotSampler> = {
  main: { timer: undefined, video: null, canvas: null, ctx: null, inFlight: false, stream: null, token: 0 },
  thumb: { timer: undefined, video: null, canvas: null, ctx: null, inFlight: false, stream: null, token: 0 },
}

function chatRoutePath(): string {
  const current = router.currentRoute?.value
  if (current?.name === 'communication-window' || current?.path === '/communication/window') {
    return '/communication/window'
  }
  return '/communication'
}

const hasActiveMedia = computed(
  () => media.hasLocalActiveMedia || (media.watching && media.hasPeerActiveMedia),
)
const visible = computed(() => media.showFloatingPip && hasActiveMedia.value)
// Mac 原生非激活浮窗接管展示时，仅隐藏 DOM 卡片，严禁卸载顶层 <audio> 播放槽。
const domVisible = computed(() => visible.value && !media.nativeFloatingPipActive)
const peerName = computed(() => media.activePeer?.name ?? '对方')
const peerInitial = computed(() => peerName.value.slice(0, 1))
const isPinned = computed(() => media.pipScope === 'always-on-top')
/** 整个共享屏幕工作区收进悬浮小窗：主画面 + 可互换的摄像头小画中画 + 快捷控制。 */
const workspace = computed(() => media.stageFloating && !!media.screenOwner)
const { main: workspaceMain, thumbs: workspaceThumbs } = useStageTiles(media, () => peerName.value)
const title = computed(() =>
  buildDirectMediaPipTitle({
    peerName: peerName.value,
    screenOwner: media.screenOwner,
    screenOn: media.screenOn,
    cameraOn: media.cameraOn,
    micOn: media.micOn,
    explicitAudioOnly: media.explicitAudioOnly,
  }),
)

const minimizedTitle = computed(() => {
  if (media.explicitAudioOnly && !media.cameraOn && !media.screenOn && !media.peerCameraVisible) {
    return `语音通话 · ${peerName.value}`
  }
  return `隐私隐藏 · ${peerName.value}`
})

const dockLabel = computed(() =>
  workspace.value ? '还原停靠' : media.surfaceVisible ? '停靠回顶栏' : '返回私聊',
)

const stopLabel = computed(() =>
  workspace.value ? (media.screenOwner === 'me' ? '停止共享' : '退出观看') : '全部停止',
)

const scopeTooltip = computed(() => {
  if (isPinned.value) return '跨应用悬浮中 · 点击切回仅 WAO 内'
  return media.nativeFloatingPipSupported
    ? '仅 WAO 内显示 · 点击跨应用悬浮'
    : '仅 WAO 内显示 · 桌面端支持跨应用悬浮'
})

const preview = computed(() => {
  const dual = media.peerCameraVisible && media.cameraOn
  if (dual && media.focusMine) {
    return { stream: media.localCamera, label: '我', initial: '我', mirrored: true, fit: 'cover' as const, isMine: true }
  }
  if (media.peerCameraVisible && media.remoteCamera) {
    return { stream: media.remoteCamera, label: peerName.value, initial: peerInitial.value, mirrored: false, fit: 'cover' as const, isMine: false }
  }
  if (media.screenOwner === 'peer' && media.remoteScreen) {
    return { stream: media.remoteScreen, label: `${peerName.value}的屏幕`, initial: peerInitial.value, mirrored: false, fit: 'contain' as const, isMine: false }
  }
  if (media.cameraOn && media.localCamera) {
    return { stream: media.localCamera, label: '我', initial: '我', mirrored: true, fit: 'cover' as const, isMine: true }
  }
  if (media.screenOn && media.localScreen) {
    return { stream: media.localScreen, label: '我的屏幕', initial: '我', mirrored: false, fit: 'contain' as const, isMine: true }
  }
  if (media.peerCameraVisible) {
    return { stream: null, label: peerName.value, initial: peerInitial.value, mirrored: false, fit: 'cover' as const, isMine: false }
  }
  if (media.cameraOn) {
    return { stream: null, label: '我', initial: '我', mirrored: true, fit: 'cover' as const, isMine: true }
  }
  return null
})

/** 非工作区双摄像头态的画中画副窗（点击可与主画面互换）。 */
const compactSubThumb = computed(() => {
  if (workspace.value || !(media.peerCameraVisible && media.cameraOn)) return null
  if (media.focusMine) {
    return {
      stream: media.remoteCamera,
      label: peerName.value,
      initial: peerInitial.value,
      mirrored: false,
      micOn: !!media.activePeerState?.audioOn,
      speaking: media.speaking.remote,
    }
  }
  return {
    stream: media.localCamera,
    label: '我',
    initial: '我',
    mirrored: true,
    micOn: media.micOn,
    speaking: media.speaking.local && media.micOn,
  }
})

/** 私聊页激活时由顶栏/伴随横幅统一展示静音提醒，浮窗内不重复渲染；离页后再由浮窗内展示。 */
const showPipMutedHint = computed(() => media.mutedSpeechHint && !media.surfaceVisible)
/** 仅在有视频或共享画面时允许全屏/放大；纯语音态禁用并给出明确提示。 */
const canFullscreenPip = computed(() => workspace.value || Boolean(preview.value))
const fullscreenTooltip = computed(() =>
  canFullscreenPip.value ? (workspace.value ? '全屏查看' : '展开画面') : '开启视频或共享后可全屏',
)

const activePosition = computed(() =>
  media.pipMinimized ? media.pipMinimizedPosition : media.pipPosition,
)

const positionStyle = computed(() =>
  activePosition.value
    ? { left: `${activePosition.value.x}px`, top: `${activePosition.value.y}px`, right: 'auto', bottom: 'auto' }
    : undefined,
)

function fallbackSize(minimized: boolean) {
  if (minimized) return { width: 236, height: 34 }
  return workspace.value ? { width: 420, height: 332 } : { width: 324, height: 244 }
}

function measureSize(minimized = media.pipMinimized) {
  const el = panel.value
  const fb = fallbackSize(minimized)
  const width = el?.offsetWidth || fb.width
  const height = el?.offsetHeight || fb.height
  return { width, height }
}

function clampPosition(x: number, y: number, minimized = media.pipMinimized) {
  const { width, height } = measureSize(minimized)
  const edge = 8
  return {
    x: Math.round(Math.max(edge, Math.min(Math.max(edge, window.innerWidth - width - edge), x))),
    y: Math.round(Math.max(edge, Math.min(Math.max(edge, window.innerHeight - height - edge), y))),
  }
}

/** 距屏幕可见边缘 <= 20px 时自动磁吸并留出 16px 呼吸边距。 */
function snapPosition(x: number, y: number, minimized = media.pipMinimized) {
  const { width, height } = measureSize(minimized)
  const clamped = clampPosition(x, y, minimized)
  const maxX = Math.max(SNAP_MARGIN, window.innerWidth - width - SNAP_MARGIN)
  const maxY = Math.max(SNAP_MARGIN, window.innerHeight - height - SNAP_MARGIN)
  let nextX = clamped.x
  let nextY = clamped.y
  if (nextX <= SNAP_THRESHOLD) nextX = SNAP_MARGIN
  else if (window.innerWidth - (nextX + width) <= SNAP_THRESHOLD) nextX = maxX
  if (nextY <= SNAP_THRESHOLD) nextY = SNAP_MARGIN
  else if (window.innerHeight - (nextY + height) <= SNAP_THRESHOLD) nextY = maxY
  return { x: Math.round(nextX), y: Math.round(nextY) }
}

function saveActivePosition(pos: { x: number; y: number }) {
  if (media.pipMinimized) media.setPipMinimizedPosition(pos)
  else media.setPipPosition(pos)
}

// 拖拽手柄只用 pointer 事件与 setPointerCapture，不阻止 mousedown 默认行为，兼容 Mac WKWebView。
function onPointerDown(event: PointerEvent) {
  if (event.button !== 0 || (event.target as HTMLElement | null)?.closest('button')) return
  const rect = panel.value?.getBoundingClientRect()
  if (!rect) return
  drag = { pointerId: event.pointerId, dx: event.clientX - rect.left, dy: event.clientY - rect.top }
  ;(event.currentTarget as HTMLElement | null)?.setPointerCapture?.(event.pointerId)
  dragging.value = true
}

function onPointerMove(event: PointerEvent) {
  if (!drag || event.pointerId !== drag.pointerId) return
  saveActivePosition(clampPosition(event.clientX - drag.dx, event.clientY - drag.dy))
}

function onPointerUp(event: PointerEvent) {
  if (!drag || event.pointerId !== drag.pointerId) return
  const targetX = event.clientX - drag.dx
  const targetY = event.clientY - drag.dy
  ;(event.currentTarget as HTMLElement | null)?.releasePointerCapture?.(event.pointerId)
  drag = null
  dragging.value = false
  saveActivePosition(snapPosition(targetX, targetY))
}

function onKeydown(event: KeyboardEvent) {
  const moves: Record<string, [number, number]> = {
    ArrowLeft: [-24, 0],
    ArrowRight: [24, 0],
    ArrowUp: [0, -24],
    ArrowDown: [0, 24],
  }
  const move = moves[event.key]
  const rect = panel.value?.getBoundingClientRect()
  if (!move || !rect) return
  event.preventDefault()
  saveActivePosition(clampPosition(rect.left + move[0], rect.top + move[1]))
}

function onResize() {
  if (media.pipPosition) {
    const fb = fallbackSize(false)
    const width = !media.pipMinimized && panel.value?.offsetWidth ? panel.value.offsetWidth : fb.width
    const height = !media.pipMinimized && panel.value?.offsetHeight ? panel.value.offsetHeight : fb.height
    media.setPipPosition({
      x: Math.round(Math.max(SNAP_MARGIN, Math.min(Math.max(SNAP_MARGIN, window.innerWidth - width - SNAP_MARGIN), media.pipPosition.x))),
      y: Math.round(Math.max(SNAP_MARGIN, Math.min(Math.max(SNAP_MARGIN, window.innerHeight - height - SNAP_MARGIN), media.pipPosition.y))),
    })
  }
  if (media.pipMinimizedPosition) {
    const fb = fallbackSize(true)
    const width = media.pipMinimized && panel.value?.offsetWidth ? panel.value.offsetWidth : fb.width
    const height = media.pipMinimized && panel.value?.offsetHeight ? panel.value.offsetHeight : fb.height
    media.setPipMinimizedPosition({
      x: Math.round(Math.max(SNAP_MARGIN, Math.min(Math.max(SNAP_MARGIN, window.innerWidth - width - SNAP_MARGIN), media.pipMinimizedPosition.x))),
      y: Math.round(Math.max(SNAP_MARGIN, Math.min(Math.max(SNAP_MARGIN, window.innerHeight - height - SNAP_MARGIN), media.pipMinimizedPosition.y))),
    })
  }
}

function onToggleScope() {
  const next = media.pipScope === 'wao-only' ? 'always-on-top' : 'wao-only'
  media.setPipScope(next)
  if (!media.nativeFloatingPipSupported && next === 'always-on-top') {
    toast('已记住跨应用悬浮偏好（在 WAO 桌面客户端下跨应用置顶生效）', 'ri-pushpin-2-line')
  }
}

function backToChat() {
  const roomId = media.activeRoomId
  if (media.surfaceVisible) {
    media.setLayoutMode('docked')
    return
  }
  media.setLayoutMode('docked')
  if (roomId) void router.push({ path: chatRoutePath(), query: { room: roomId } })
}

function stopAll() {
  void media.stopAll('user')
}

function focusTile(key: StageFocus) {
  media.setStageFocus(key)
}

function swapCompactCameras() {
  if (media.focusMine) media.toggleFocusPeer(true)
  else media.toggleFocusMine(true)
}

function togglePipCamera() {
  const roomId = media.activeRoomId
  const peer = roomId ? media.peers[roomId] : undefined
  if (media.cameraOn) void media.stopCamera()
  else if (roomId && peer) void media.startCamera(roomId, peer)
}

function togglePipScreen() {
  const roomId = media.activeRoomId
  const peer = roomId ? media.peers[roomId] : undefined
  if (media.screenOn) void media.stopScreenShare()
  else if (roomId && peer) void media.startScreenShare(roomId, peer)
}

async function dockWorkspace(fullscreen = false) {
  const roomId = media.activeRoomId
  const needsRoute = !media.surfaceVisible && !!roomId
  media.toggleStageFloating(false)
  media.setLayoutMode('docked')
  if (needsRoute) await router.push({ path: chatRoutePath(), query: { room: roomId } })
  if (fullscreen) media.toggleStageFullscreen(true)
}

function onDockClick() {
  if (workspace.value) void dockWorkspace(false)
  else backToChat()
}

function onFullscreenClick() {
  if (!canFullscreenPip.value) return
  if (workspace.value) {
    void dockWorkspace(true)
    return
  }
  media.toggleCompanion(false)
  backToChat()
}

function onStopClick() {
  if (workspace.value) {
    if (media.screenOwner === 'me') void media.stopScreenShare()
    else void media.stopAll('user')
    return
  }
  stopAll()
}

function onMediaDblClick() {
  if (workspace.value) void dockWorkspace(true)
  else backToChat()
}

async function bindAudio() {
  await nextTick()
  const el = audio.value
  if (!el) return
  if (el.srcObject !== media.remoteAudio) el.srcObject = media.remoteAudio
  const sink = media.selectedDevices.speaker
  const target = el as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }
  if (sink && typeof target.setSinkId === 'function') await target.setSinkId(sink).catch(() => undefined)
  if (media.remoteAudio) playAudio()
}

/** 对方声音被自动播放策略拦截时提示轻点恢复；AbortError（切流打断）忽略。 */
function playAudio() {
  const el = audio.value
  if (!el) return
  let result: Promise<void> | undefined
  try {
    result = el.play?.()
  } catch {
    return
  }
  result?.then?.(
    () => media.setAudioBlocked(false),
    (error: unknown) => {
      if ((error as { name?: string })?.name === 'NotAllowedError') media.setAudioBlocked(true)
    },
  )
}

function resolvePipSampleStream(source: string): MediaStream | null {
  // 本屏共享由 Mac 原生 SCStream CVPixelBuffer/IOSurface 零拷贝渲染，前端绝不重复抽帧。
  if (source === 'local-screen' || !source) return null
  if (source === 'remote-screen') return media.remoteScreen
  if (source === 'remote-camera') return media.remoteCamera
  if (source === 'local-camera') return media.localCamera
  return null
}

function stopSlotSampler(slot: DirectMediaPipSlot) {
  const s = samplers[slot]
  s.token += 1
  if (s.timer !== undefined) {
    clearInterval(s.timer)
    s.timer = undefined
  }
  if (s.video) {
    try {
      s.video.pause?.()
      s.video.srcObject = null
    } catch {
      /* ignore */
    }
    s.video = null
  }
  s.canvas = null
  s.ctx = null
  s.stream = null
  s.inFlight = false
}

function stopAllSlotSamplers() {
  stopSlotSampler('main')
  stopSlotSampler('thumb')
}

function syncSlotSampler(slot: DirectMediaPipSlot, stream: MediaStream | null) {
  const s = samplers[slot]
  if (!media.nativeFloatingPipActive || media.pipMinimized || !stream) {
    stopSlotSampler(slot)
    return
  }
  if (s.stream === stream && s.timer !== undefined) return
  stopSlotSampler(slot)
  if (typeof document === 'undefined') return
  const limits = slot === 'main' ? NATIVE_PIP_MAIN_MAX : NATIVE_PIP_THUMB_MAX
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.autoplay = true
  video.srcObject = stream
  try {
    void video.play?.()?.catch?.(() => undefined)
  } catch {
    /* ignore */
  }
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext?.('2d') ?? null
  if (!ctx) {
    video.srcObject = null
    return
  }
  const runToken = ++s.token
  s.video = video
  s.canvas = canvas
  s.ctx = ctx
  s.stream = stream
  s.inFlight = false
  s.timer = setInterval(() => {
    if (
      !media.nativeFloatingPipActive ||
      media.pipMinimized ||
      s.token !== runToken ||
      s.inFlight ||
      !s.video ||
      !s.canvas ||
      !s.ctx
    ) {
      return
    }
    if (s.video.readyState < 2) return
    const vw = s.video.videoWidth
    const vh = s.video.videoHeight
    if (!vw || !vh) return
    const scale = Math.min(1, limits.width / vw, limits.height / vh)
    const w = Math.max(2, Math.round(vw * scale) & ~1)
    const h = Math.max(2, Math.round(vh * scale) & ~1)
    if (s.canvas.width !== w || s.canvas.height !== h) {
      s.canvas.width = w
      s.canvas.height = h
    }
    try {
      s.ctx.drawImage(s.video, 0, 0, w, h)
      const dataUrl = s.canvas.toDataURL('image/jpeg', 0.62)
      const comma = dataUrl.indexOf(',')
      if (comma < 0) return
      const b64 = dataUrl.slice(comma + 1)
      if (!b64) return
      s.inFlight = true
      void pushNativeFloatingPipFrame(slot, b64).finally(() => {
        if (s.token === runToken) s.inFlight = false
      })
    } catch {
      /* ignore transient draw error */
    }
  }, limits.intervalMs)
}

watch(
  () =>
    [
      media.nativeFloatingPipActive,
      media.pipMinimized,
      media.nativeFloatingPipState.mainSource,
      media.nativeFloatingPipState.thumbSource,
      media.remoteScreen,
      media.remoteCamera,
      media.localCamera,
    ] as const,
  ([active, minimized, mainSource, thumbSource]) => {
    if (!active || minimized) {
      stopAllSlotSamplers()
      return
    }
    syncSlotSampler('main', resolvePipSampleStream(mainSource))
    syncSlotSampler('thumb', resolvePipSampleStream(thumbSource))
  },
  { immediate: true },
)

watch(
  () => media.pipNavigationRequest,
  async (req) => {
    if (!req || !req.roomId) return
    await router.push({ path: chatRoutePath(), query: { room: req.roomId } })
    if (req.fullscreen) media.toggleStageFullscreen(true)
  },
)

watch(() => [media.remoteAudio, media.selectedDevices.speaker] as const, () => void bindAudio())

onMounted(() => window.addEventListener('resize', onResize))
onBeforeUnmount(() => {
  stopAllSlotSamplers()
  window.removeEventListener('resize', onResize)
})
</script>

<template>
  <audio v-if="media.remoteAudio" ref="audio" class="dm-audio-sink" autoplay aria-hidden="true" />
  <button
    v-if="media.remoteAudio && media.audioBlocked"
    type="button"
    class="dm-audio-resume dm-ui"
    data-testid="dm-audio-resume"
    @click="playAudio"
  >
    <i class="ri-volume-up-line" aria-hidden="true" />对方声音被浏览器拦截，轻点恢复播放
  </button>
  <aside
    v-if="domVisible"
    ref="panel"
    class="dm-pip dm-ui"
    :class="{
      'is-dragging': dragging,
      'is-workspace': workspace && !media.pipMinimized,
      'is-minimized': media.pipMinimized,
      'is-pinned': isPinned,
    }"
    :style="positionStyle"
    role="region"
    :aria-label="media.pipMinimized ? '伴随通话隐私微胶囊' : workspace ? '共享屏幕悬浮小窗' : '摄像头与共享屏幕进行中'"
    data-testid="dm-floating-pip"
    :data-mode="media.pipMinimized ? 'minimized' : workspace ? 'workspace' : 'compact'"
    :data-minimized="media.pipMinimized ? 'true' : 'false'"
    :data-scope="media.pipScope"
  >
    <!-- 1 行隐私微胶囊态：彻底隐藏画面并暂停帧推送，不断流 -->
    <div
      v-if="media.pipMinimized"
      class="dm-pip-handle dm-pip-min-row"
      tabindex="0"
      role="button"
      aria-roledescription="可拖动"
      aria-label="拖动隐私微胶囊，双击展开画面"
      data-testid="dm-pip-micropill"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerUp"
      @keydown="onKeydown"
      @dblclick="media.setPipMinimized(false)"
    >
      <span class="dm-pip-lights" aria-hidden="true">
        <span v-if="media.screenOn" class="dm-live-dot is-screen" />
        <span v-else class="dm-live-dot" />
      </span>
      <strong class="dm-pip-min-title">{{ minimizedTitle }}</strong>
      <div class="dm-pip-min-actions">
        <button
          type="button"
          class="dm-min-btn"
          :class="{ 'is-muted': !media.micOn }"
          :aria-pressed="media.micOn"
          :aria-label="media.micOn ? '静音' : '开麦'"
          :title="media.micOn ? '静音' : '已静音 · 点击开麦'"
          data-testid="dm-pip-min-mic"
          @click.stop="media.toggleMicrophone()"
        >
          <i :class="media.micOn ? 'ri-mic-line' : 'ri-mic-off-line'" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="dm-min-btn is-expand"
          aria-label="展开伴随画面"
          title="展开画面"
          data-testid="dm-pip-expand"
          @click.stop="media.setPipMinimized(false)"
        >
          <i class="ri-expand-diagonal-line" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="dm-min-btn is-hangup"
          aria-label="挂断通话"
          title="挂断"
          data-testid="dm-pip-min-hangup"
          @click.stop="stopAll"
        >
          <i class="ri-phone-fill dm-hangup-icon" aria-hidden="true" />
        </button>
      </div>
    </div>

    <!-- 展开态：32px 极简顶栏 + 主/副画面 + 居中悬浮 5 键磨砂纯图标胶囊 dock -->
    <template v-else>
      <div
        class="dm-pip-handle"
        tabindex="0"
        role="button"
        aria-roledescription="可拖动"
        aria-label="拖动悬浮小窗，或用方向键移动"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
        @keydown="onKeydown"
      >
        <span class="dm-pip-lights" aria-hidden="true">
          <span v-if="media.screenOn" class="dm-live-dot is-screen" />
          <span v-if="media.cameraOn" class="dm-live-dot" />
          <span v-if="!media.screenOn && !media.cameraOn" class="dm-live-dot" :class="{ 'is-watch': !media.explicitAudioOnly }" />
        </span>
        <strong class="dm-pip-title" :title="title">{{ title }}</strong>
        <DirectMediaLinkStatus v-if="workspace" tone="dark" align="end" compact />
        <DirectMediaSignal v-else :quality="media.quality" :status="media.connection" :phase="media.linkPhase" tone="dark" align="end" />
        <div class="dm-pip-top-actions">
          <button
            type="button"
            class="dm-top-icon"
            :class="{ 'is-pinned': isPinned }"
            :aria-pressed="isPinned"
            :aria-label="scopeTooltip"
            :title="scopeTooltip"
            data-testid="dm-pip-scope"
            @click.stop="onToggleScope"
          >
            <i :class="isPinned ? 'ri-pushpin-2-fill' : 'ri-pushpin-2-line'" aria-hidden="true" />
            <span class="dm-dock-tip" role="tooltip">{{ scopeTooltip }}</span>
          </button>
          <button
            type="button"
            class="dm-top-icon"
            aria-label="最小化为 1 行隐私微胶囊"
            title="最小化为隐私胶囊（不断流）"
            data-testid="dm-pip-minimize"
            @click.stop="media.setPipMinimized(true)"
          >
            <i class="ri-subtract-line" aria-hidden="true" />
            <span class="dm-dock-tip" role="tooltip">隐私最小化</span>
          </button>
        </div>
      </div>

      <!-- 共享屏幕工作区画面 -->
      <template v-if="workspace">
        <div class="dm-pip-workspace" data-testid="dm-pip-workspace">
          <button
            v-if="workspaceMain"
            type="button"
            class="dm-pip-main"
            :class="{ 'is-swappable': workspaceMain.key !== 'screen' }"
            :aria-label="workspaceMain.key === 'screen' ? `${workspaceMain.label}（主画面，双击全屏）` : '点击切回共享屏幕'"
            :title="workspaceMain.key === 'screen' ? `${workspaceMain.label}（双击全屏）` : '点击切回共享屏幕'"
            :data-focus="workspaceMain.key"
            data-testid="dm-pip-main"
            @click="workspaceMain.key !== 'screen' && focusTile('screen')"
            @dblclick.stop="onMediaDblClick"
          >
            <DirectMediaVideo
              :key="workspaceMain.key"
              :stream="workspaceMain.stream"
              :label="workspaceMain.label"
              :initial="workspaceMain.initial"
              :fit="workspaceMain.fit"
              :mirrored="workspaceMain.mirrored"
              :show-mic="workspaceMain.showMic"
              :mic-on="workspaceMain.micOn"
              :speaking="workspaceMain.speaking"
              :placeholder="workspaceMain.placeholder"
            />
            <DirectMediaReactionLayer :reactions="media.reactions" />
            <span
              v-if="showPipMutedHint"
              class="dm-pip-muted-pill"
              role="status"
              data-testid="dm-pip-muted-hint"
              @click.stop="media.toggleMicrophone()"
            >
              <i class="ri-mic-off-line" aria-hidden="true" />你当前处于静音状态 · 点击开麦
            </span>
          </button>
          <div v-if="workspaceThumbs.length" class="dm-pip-thumbs">
            <button
              v-for="tile in workspaceThumbs"
              :key="tile.key"
              type="button"
              class="dm-pip-thumb"
              :aria-label="tile.action"
              :title="tile.action"
              :data-testid="`dm-pip-tile-${tile.key}`"
              @click="focusTile(tile.key)"
            >
              <DirectMediaVideo
                :stream="tile.stream"
                :label="tile.label"
                :initial="tile.initial"
                :fit="tile.fit"
                :mirrored="tile.mirrored"
                :show-mic="tile.showMic"
                :mic-on="tile.micOn"
                :speaking="tile.speaking"
                compact
              />
              <span class="dm-pip-thumb-tip" aria-hidden="true">
                <i :class="tile.key === 'screen' ? 'ri-arrow-go-back-line' : 'ri-arrow-left-right-line'" />
              </span>
            </button>
          </div>
        </div>
      </template>

      <!-- 摄像头 / 无视频柔和头像占位 -->
      <template v-else>
        <div
          v-if="preview"
          class="dm-pip-media"
          title="双击回到聊天停靠"
          data-testid="dm-pip-media"
          @dblclick="onMediaDblClick"
        >
          <DirectMediaVideo
            :stream="preview.stream"
            :label="preview.label"
            :mirrored="preview.mirrored"
            :fit="preview.fit"
            :speaking="preview.isMine ? media.speaking.local && media.micOn : media.speaking.remote"
            :mic-on="preview.isMine ? media.micOn : !!media.activePeerState?.audioOn"
            :initial="preview.initial"
            compact
          />
          <button
            v-if="compactSubThumb"
            type="button"
            class="dm-pip-sub-thumb"
            aria-label="点击互换主副画面"
            title="点击互换主副画面"
            data-testid="dm-pip-sub-thumb"
            @click.stop="swapCompactCameras"
          >
            <DirectMediaVideo
              :stream="compactSubThumb.stream"
              :label="compactSubThumb.label"
              :initial="compactSubThumb.initial"
              :mirrored="compactSubThumb.mirrored"
              :mic-on="compactSubThumb.micOn"
              :speaking="compactSubThumb.speaking"
              compact
            />
            <span class="dm-pip-thumb-tip" aria-hidden="true">
              <i class="ri-arrow-left-right-line" />
            </span>
          </button>
          <DirectMediaReactionLayer :reactions="media.reactions" />
          <button
            v-if="showPipMutedHint"
            type="button"
            class="dm-pip-muted-pill"
            role="status"
            data-testid="dm-pip-muted-hint"
            @click.stop="media.toggleMicrophone()"
          >
            <i class="ri-mic-off-line" aria-hidden="true" />你当前处于静音状态 · 点击开麦
          </button>
        </div>

        <div
          v-else
          class="dm-pip-media is-audio-only"
          :class="{ 'has-muted-hint': showPipMutedHint }"
          title="双击回到聊天"
          data-testid="dm-pip-audio-placeholder"
          @dblclick="onMediaDblClick"
        >
          <button
            v-if="showPipMutedHint"
            type="button"
            class="dm-pip-muted-pill"
            role="status"
            data-testid="dm-pip-muted-hint"
            @click.stop="media.toggleMicrophone()"
          >
            <i class="ri-mic-off-line" aria-hidden="true" />你当前处于静音状态 · 点击开麦
          </button>
          <div class="dm-pip-avatar-card">
            <span class="dm-pip-avatar" :class="{ 'is-speaking': media.speaking.remote || (media.speaking.local && media.micOn) }">
              {{ peerInitial }}
            </span>
            <span class="dm-pip-avatar-name">{{ peerName }}</span>
            <span class="dm-pip-avatar-sub">{{ media.micOn ? '语音通话中' : '当前已静音' }}</span>
          </div>
        </div>
      </template>

      <!-- 居中悬浮磨砂纯图标 5 键胶囊底栏 dock -->
      <div class="dm-pip-dock-wrap">
        <div class="dm-pip-dock" role="toolbar" aria-label="伴随通话快捷控制" data-testid="dm-pip-dock-bar">
          <button
            type="button"
            class="dm-dock-btn"
            :class="media.micOn ? 'is-active' : 'is-muted'"
            :aria-pressed="media.micOn"
            :aria-label="media.micOn ? '静音' : '已静音，点击开麦'"
            :title="media.micOn ? '静音' : '已静音 · 点击开麦'"
            data-testid="dm-pip-mic"
            @click="media.toggleMicrophone()"
          >
            <i :class="media.micOn ? 'ri-mic-line' : 'ri-mic-off-line'" aria-hidden="true" />
            <span class="dm-dock-tip" role="tooltip">{{ media.micOn ? '静音' : '开麦' }}</span>
          </button>
          <button
            type="button"
            class="dm-dock-btn"
            :class="{ 'is-active': media.cameraOn }"
            :aria-pressed="media.cameraOn"
            :aria-label="media.cameraOn ? '关闭摄像头' : '开启摄像头'"
            :title="media.cameraOn ? '关闭摄像头' : '开启摄像头'"
            data-testid="dm-pip-camera"
            @click="togglePipCamera"
          >
            <i :class="media.cameraOn ? 'ri-video-on-line' : 'ri-video-off-line'" aria-hidden="true" />
            <span class="dm-dock-tip" role="tooltip">{{ media.cameraOn ? '关摄像头' : '开摄像头' }}</span>
          </button>
          <button
            type="button"
            class="dm-dock-btn"
            :class="{ 'is-active': media.screenOn }"
            :aria-pressed="media.screenOn"
            :aria-label="media.screenOn ? '停止共享屏幕' : '共享屏幕'"
            :title="media.screenOn ? '停止共享屏幕' : '共享屏幕'"
            :disabled="media.busy === 'screen'"
            data-testid="dm-pip-screen"
            @click="togglePipScreen"
          >
            <i class="ri-computer-line" aria-hidden="true" />
            <span class="dm-dock-tip" role="tooltip">{{ media.screenOn ? '停止共享' : '共享屏幕' }}</span>
          </button>
          <button
            type="button"
            class="dm-dock-btn"
            :aria-label="dockLabel"
            :title="dockLabel"
            :data-testid="workspace ? 'dm-pip-dock' : 'dm-pip-back'"
            @click="onDockClick"
          >
            <i :class="workspace || media.surfaceVisible ? 'ri-layout-top-line' : 'ri-chat-3-line'" aria-hidden="true" />
            <span class="dm-sr-only">{{ dockLabel }}</span>
            <span class="dm-dock-tip" role="tooltip">{{ dockLabel }}</span>
          </button>
          <button
            type="button"
            class="dm-dock-btn"
            :class="{ 'is-disabled': !canFullscreenPip }"
            :aria-disabled="!canFullscreenPip"
            :aria-label="fullscreenTooltip"
            :title="fullscreenTooltip"
            data-testid="dm-pip-fullscreen"
            @click="onFullscreenClick"
          >
            <i class="ri-fullscreen-line" aria-hidden="true" />
            <span class="dm-dock-tip" role="tooltip">{{ fullscreenTooltip }}</span>
          </button>
          <button
            type="button"
            class="dm-dock-btn is-hangup"
            :aria-label="stopLabel"
            :title="stopLabel"
            :data-testid="workspace ? 'dm-pip-stop-share' : 'dm-pip-stop'"
            @click="onStopClick"
          >
            <i class="ri-phone-fill dm-hangup-icon" aria-hidden="true" />
            <span class="dm-sr-only">{{ stopLabel }}</span>
            <span class="dm-dock-tip" role="tooltip">{{ stopLabel }}</span>
          </button>
        </div>
      </div>
    </template>
  </aside>
</template>

<style scoped>
.dm-audio-sink {
  position: fixed;
  width: 1px;
  height: 1px;
  opacity: 0;
  pointer-events: none;
}

.dm-audio-resume {
  position: fixed;
  left: 50%;
  bottom: 24px;
  z-index: 2601;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 14px;
  border: 1px solid var(--wao-warning-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
  box-shadow: var(--wao-shadow-pop);
  font-family: inherit;
  font-size: var(--wao-font-help);
  cursor: pointer;
  transform: translateX(-50%);
}

.dm-pip {
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: 2600;
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: 324px;
  padding: 4px 10px 10px;
  border: 1px solid var(--wao-dm-pip-line);
  border-radius: var(--wao-dm-pip-radius);
  background: var(--wao-dm-pip-bg);
  box-shadow: var(--wao-dm-pip-shadow);
  backdrop-filter: blur(18px);
  color: var(--wao-dm-pip-text);
  font-size: var(--wao-font-caption);
  transition:
    width 0.2s ease,
    border-radius 0.2s ease,
    padding 0.2s ease;
}

.dm-pip.is-workspace {
  right: 16px;
  bottom: 16px;
  width: 420px;
}

.dm-pip.is-minimized {
  width: auto;
  min-width: 220px;
  max-width: 272px;
  height: 34px;
  gap: 0;
  padding: 0 6px 0 12px;
  border-radius: var(--wao-radius-pill);
  justify-content: center;
}

.dm-pip.is-dragging {
  transition: none;
}

/* 32px 极简顶栏 */
.dm-pip-handle {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  min-height: 32px;
  margin: 0 -2px;
  padding: 0 2px;
  border-radius: var(--wao-radius-control);
  cursor: grab;
  touch-action: none;
  user-select: none;
}

.dm-pip.is-minimized .dm-pip-handle {
  height: 32px;
  margin: 0;
  padding: 0;
  gap: 8px;
}

.dm-pip.is-dragging .dm-pip-handle {
  cursor: grabbing;
}

.dm-pip-handle:focus-visible {
  outline: 2px solid var(--wao-dm-pip-text);
  outline-offset: 1px;
}

.dm-pip-lights {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 0 2px;
  flex: none;
}

.dm-live-dot.is-watch {
  background: var(--wao-dm-pip-text-2);
  color: var(--wao-dm-pip-text-2);
}

.dm-live-dot.is-watch::after {
  display: none;
}

.dm-pip-title,
.dm-pip-min-title {
  flex: 1;
  overflow: hidden;
  min-width: 0;
  font-size: var(--wao-font-caption);
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dm-pip-top-actions {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex: none;
}

.dm-ui .dm-pip-top-actions > button.dm-top-icon[type='button'] {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-dm-pip-text-2);
  font-family: inherit;
  font-size: var(--wao-font-help);
  line-height: 1;
  cursor: pointer;
  transition:
    background-color 0.16s ease,
    border-color 0.16s ease,
    color 0.16s ease;
}

.dm-ui .dm-pip-top-actions > button.dm-top-icon[type='button']:hover {
  background: var(--wao-dm-pip-topbtn-hover);
  color: var(--wao-dm-pip-text);
}

.dm-ui .dm-pip-top-actions > button.dm-top-icon.is-pinned[type='button'],
.dm-ui .dm-pip-top-actions > button.dm-top-icon.is-pinned[type='button']:hover {
  border-color: var(--wao-dm-pip-pin-line);
  background: var(--wao-dm-pip-pin-bg);
  color: var(--wao-dm-pip-pin-text);
}

.dm-ui .dm-pip-top-actions > button.dm-top-icon.is-pinned[type='button']:hover {
  background: var(--wao-dm-pip-pin-hover);
}

.dm-ui .dm-pip-top-actions > button.dm-top-icon[type='button']:focus-visible {
  outline: 2px solid var(--wao-dm-pip-text);
  outline-offset: 1px;
}

/* 1 行隐私微胶囊内按钮 */
.dm-pip-min-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
}

.dm-ui .dm-pip-min-actions > button.dm-min-btn[type='button'] {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 1px solid var(--wao-dm-dock-line);
  border-radius: 50%;
  background: var(--wao-dm-dock-btn-bg);
  color: var(--wao-dm-dock-btn-text);
  font-family: inherit;
  font-size: var(--wao-font-caption);
  line-height: 1;
  cursor: pointer;
  transition: background-color 0.16s ease;
}

.dm-ui .dm-pip-min-actions > button.dm-min-btn[type='button']:hover {
  background: var(--wao-dm-dock-btn-hover);
}

.dm-ui .dm-pip-min-actions > button.dm-min-btn.is-muted[type='button'] {
  border-color: var(--wao-dm-dock-muted-line);
  background: var(--wao-dm-dock-muted-bg);
  color: var(--wao-dm-dock-muted-text);
}

.dm-ui .dm-pip-min-actions > button.dm-min-btn.is-muted[type='button']:hover {
  background: var(--wao-dm-dock-muted-hover);
}

.dm-ui .dm-pip-min-actions > button.dm-min-btn.is-hangup[type='button'] {
  border-color: var(--wao-dm-dock-hangup-bg);
  background: var(--wao-dm-dock-hangup-bg);
  color: var(--wao-dm-dock-hangup-text);
}

.dm-ui .dm-pip-min-actions > button.dm-min-btn.is-hangup[type='button']:hover {
  border-color: var(--wao-dm-dock-hangup-hover);
  background: var(--wao-dm-dock-hangup-hover);
}

.dm-ui .dm-pip-min-actions > button.dm-min-btn[type='button']:focus-visible {
  outline: 2px solid var(--wao-dm-pip-text);
  outline-offset: 1px;
}

/* 工作区主/副画面 */
.dm-pip-workspace {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.dm-ui .dm-pip-workspace > button.dm-pip-main[type='button'] {
  position: relative;
  display: block;
  width: 100%;
  aspect-ratio: 16 / 9;
  padding: 0;
  border: 0;
  border-radius: var(--wao-dm-pip-media-radius);
  background: transparent;
  overflow: hidden;
  cursor: default;
}

.dm-ui .dm-pip-workspace > button.dm-pip-main.is-swappable[type='button'] {
  cursor: pointer;
}

.dm-pip-thumbs {
  position: static;
  display: flex;
  gap: 6px;
}

.dm-ui .dm-pip-thumbs > button.dm-pip-thumb[type='button'] {
  position: relative;
  flex: none;
  width: 96px;
  height: 54px;
  padding: 0;
  border: 0;
  border-radius: var(--wao-dm-pip-media-radius);
  background: transparent;
  cursor: pointer;
}

.dm-ui .dm-pip-thumbs > button.dm-pip-thumb[type='button']:focus-visible {
  outline: 2px solid var(--wao-dm-pip-text);
  outline-offset: 2px;
}

.dm-pip-thumb:hover :deep(.dm-video),
.dm-pip-thumb:focus-visible :deep(.dm-video),
.dm-pip-sub-thumb:hover :deep(.dm-video),
.dm-pip-sub-thumb:focus-visible :deep(.dm-video) {
  border-color: var(--wao-dm-pip-text-2);
}

.dm-pip-thumb-tip {
  position: absolute;
  top: 4px;
  right: 4px;
  z-index: 3;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: var(--wao-dm-label-bg);
  color: var(--wao-dm-label-text);
  font-size: var(--wao-font-caption);
  pointer-events: none;
  opacity: 0;
  transition: opacity 0.16s ease;
}

.dm-pip-thumb:hover .dm-pip-thumb-tip,
.dm-pip-thumb:focus-visible .dm-pip-thumb-tip,
.dm-pip-sub-thumb:hover .dm-pip-thumb-tip,
.dm-pip-sub-thumb:focus-visible .dm-pip-thumb-tip {
  opacity: 1;
}

.dm-pip-workspace :deep(.dm-video),
.dm-pip-media :deep(.dm-video) {
  border-color: var(--wao-dm-pip-line);
  border-radius: var(--wao-dm-pip-media-radius);
  box-shadow: none;
}

/* 摄像头 & 无视频头像占位 */
.dm-pip-media {
  position: relative;
  width: 100%;
  aspect-ratio: 16 / 9;
  border-radius: var(--wao-dm-pip-media-radius);
  overflow: hidden;
}

.dm-pip-media.is-audio-only {
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--wao-dm-pip-line);
  background: var(--wao-dm-placeholder-bg);
}

.dm-pip-avatar-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 5px;
}

.dm-pip-media.is-audio-only.has-muted-hint .dm-pip-avatar-card {
  padding-top: 22px;
}

.dm-pip-avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 48px;
  height: 48px;
  border-radius: 50%;
  background: var(--wao-dm-avatar-bg);
  color: var(--wao-dm-avatar-text);
  box-shadow: var(--wao-dm-avatar-ring);
  font-size: var(--wao-font-section);
  font-weight: 600;
}

.dm-pip-avatar.is-speaking {
  box-shadow: var(--wao-dm-speaking-ring);
}

.dm-pip-avatar-name {
  color: var(--wao-dm-pip-text);
  font-size: var(--wao-font-help);
  font-weight: 600;
}

.dm-pip-avatar-sub {
  color: var(--wao-dm-pip-text-2);
  font-size: var(--wao-font-caption);
}

.dm-pip-media :deep(.dm-video.is-compact .dm-video-label) {
  left: 8px;
  bottom: 8px;
}

/* 非工作区双摄画中画副窗 */
.dm-ui .dm-pip-media > button.dm-pip-sub-thumb[type='button'] {
  position: absolute;
  right: 10px;
  bottom: 10px;
  z-index: 4;
  width: 88px;
  height: 50px;
  padding: 0;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  box-shadow: var(--wao-dm-tile-shadow);
  cursor: pointer;
  transition: box-shadow 0.16s ease;
}

.dm-ui .dm-pip-media > button.dm-pip-sub-thumb[type='button']:hover,
.dm-ui .dm-pip-media > button.dm-pip-sub-thumb[type='button']:focus-visible {
  outline: none;
  box-shadow: var(--wao-dm-subthumb-focus-ring);
}

/* 静音开口琥珀微胶囊提醒 */
.dm-pip-muted-pill {
  position: absolute;
  top: 8px;
  left: 50%;
  z-index: 6;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: calc(100% - 16px);
  padding: 3px 10px;
  border: 1px solid var(--wao-dm-amber-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-dm-amber-bg);
  color: var(--wao-dm-amber-text);
  font-family: inherit;
  font-size: var(--wao-font-caption);
  font-weight: 600;
  line-height: 1.4;
  white-space: nowrap;
  cursor: pointer;
  transform: translateX(-50%);
  transition: background-color 0.16s ease;
}

.dm-pip-muted-pill:hover {
  background: var(--wao-dm-amber-hover);
}

/* 居中悬浮磨砂纯图标 5 键胶囊底栏 dock（顶部预留呼吸间距，保证 Tooltip 与视频底角零重叠） */
.dm-pip-dock-wrap {
  display: flex;
  justify-content: center;
  padding-top: 12px;
}

.dm-pip-dock {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 5px 8px;
  border: 1px solid var(--wao-dm-dock-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-dm-dock-bg);
  box-shadow: var(--wao-dm-dock-shadow);
  backdrop-filter: blur(14px);
}

.dm-ui .dm-pip-dock > button.dm-dock-btn[type='button'] {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 1px solid var(--wao-dm-dock-line);
  border-radius: 50%;
  background: var(--wao-dm-dock-btn-bg);
  color: var(--wao-dm-dock-btn-text);
  font-family: inherit;
  font-size: var(--wao-font-body);
  line-height: 1;
  cursor: pointer;
  transition:
    background-color 0.16s ease,
    border-color 0.16s ease,
    color 0.16s ease,
    transform 0.14s ease;
}

.dm-ui .dm-pip-dock > button.dm-dock-btn[type='button']:hover {
  background: var(--wao-dm-dock-btn-hover);
  transform: translateY(-1px);
}

.dm-ui .dm-pip-dock > button.dm-dock-btn.is-active[type='button'],
.dm-ui .dm-pip-dock > button.dm-dock-btn.is-active[type='button']:hover {
  border-color: var(--wao-dm-stage-active-bg);
  background: var(--wao-dm-stage-active-bg);
  color: var(--wao-dm-stage-active-text);
}

.dm-ui .dm-pip-dock > button.dm-dock-btn.is-muted[type='button'] {
  border-color: var(--wao-dm-dock-muted-line);
  background: var(--wao-dm-dock-muted-bg);
  color: var(--wao-dm-dock-muted-text);
}

.dm-ui .dm-pip-dock > button.dm-dock-btn.is-muted[type='button']:hover {
  background: var(--wao-dm-dock-muted-hover);
}

.dm-ui .dm-pip-dock > button.dm-dock-btn.is-hangup[type='button'] {
  border-color: var(--wao-dm-dock-hangup-bg);
  background: var(--wao-dm-dock-hangup-bg);
  color: var(--wao-dm-dock-hangup-text);
}

.dm-ui .dm-pip-dock > button.dm-dock-btn.is-hangup[type='button']:hover {
  border-color: var(--wao-dm-dock-hangup-hover);
  background: var(--wao-dm-dock-hangup-hover);
}

.dm-ui .dm-pip-dock > button.dm-dock-btn.is-disabled[type='button'],
.dm-ui .dm-pip-dock > button.dm-dock-btn.is-disabled[type='button']:hover {
  cursor: not-allowed;
  transform: none;
  background: var(--wao-dm-dock-btn-bg);
}

.dm-ui .dm-pip-dock > button.dm-dock-btn.is-disabled[type='button'] > i {
  opacity: 0.36;
}

.dm-ui .dm-pip-dock > button.dm-dock-btn[type='button']:focus-visible {
  outline: 2px solid var(--wao-dm-pip-text);
  outline-offset: 2px;
}

.dm-hangup-icon {
  display: inline-block;
  transform: rotate(135deg);
}

/* 悬停 Tooltip（高度 20-22px，悬于视频与底栏呼吸间隙内，零重叠、零裁切、高对比） */
.dm-dock-tip {
  position: absolute;
  left: 50%;
  bottom: calc(100% + 4px);
  z-index: 20;
  padding: 2px 7px;
  border: 1px solid var(--wao-dm-tooltip-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-dm-tooltip-bg);
  color: var(--wao-dm-tooltip-text);
  box-shadow: var(--wao-dm-tooltip-shadow);
  font-size: var(--wao-font-caption);
  font-weight: 500;
  line-height: 1.3;
  white-space: nowrap;
  pointer-events: none;
  opacity: 0;
  transform: translate(-50%, 3px);
  transition:
    opacity 0.14s ease,
    transform 0.14s ease;
}

.dm-top-icon:hover > .dm-dock-tip,
.dm-top-icon:focus-visible > .dm-dock-tip,
.dm-dock-btn:hover > .dm-dock-tip,
.dm-dock-btn:focus-visible > .dm-dock-tip {
  opacity: 1;
  transform: translate(-50%, 0);
}

/* 首/末底栏按钮 Tooltip 适度内收对齐，确保窄屏下不越出浮窗边界 */
.dm-pip-dock > button.dm-dock-btn:first-child > .dm-dock-tip {
  left: 0;
  transform: translateY(3px);
}

.dm-pip-dock > button.dm-dock-btn:first-child:hover > .dm-dock-tip,
.dm-pip-dock > button.dm-dock-btn:first-child:focus-visible > .dm-dock-tip {
  transform: translateY(0);
}

.dm-pip-dock > button.dm-dock-btn:last-child > .dm-dock-tip {
  left: auto;
  right: 0;
  transform: translateY(3px);
}

.dm-pip-dock > button.dm-dock-btn:last-child:hover > .dm-dock-tip,
.dm-pip-dock > button.dm-dock-btn:last-child:focus-visible > .dm-dock-tip {
  transform: translateY(0);
}

/* 顶栏右侧按钮的 Tooltip 右对齐，防止超出浮窗右缘 */
.dm-top-icon > .dm-dock-tip {
  left: auto;
  right: 0;
  transform: translateY(3px);
}

.dm-top-icon:hover > .dm-dock-tip,
.dm-top-icon:focus-visible > .dm-dock-tip {
  transform: translateY(0);
}

@media (max-width: 760px) {
  .dm-pip {
    right: 12px;
    bottom: calc(76px + env(safe-area-inset-bottom, 0px));
    width: min(324px, calc(100vw - 24px));
  }
  .dm-pip.is-workspace {
    right: 12px;
    bottom: calc(76px + env(safe-area-inset-bottom, 0px));
    width: min(420px, calc(100vw - 24px));
  }
  .dm-pip.is-minimized {
    width: auto;
    max-width: calc(100vw - 24px);
  }
}

@media (prefers-reduced-motion: reduce) {
  .dm-pip,
  .dm-pip-thumb-tip,
  .dm-dock-tip,
  .dm-pip-muted-pill,
  .dm-ui .dm-pip-top-actions > button.dm-top-icon[type='button'],
  .dm-ui .dm-pip-min-actions > button.dm-min-btn[type='button'],
  .dm-ui .dm-pip-dock > button.dm-dock-btn[type='button'] {
    transition: none;
  }
}

@media print {
  .dm-pip {
    display: none;
  }
}
</style>
