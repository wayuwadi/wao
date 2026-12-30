<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { pushNativeFloatingPipFrame } from '@/services/directMediaBridge'
import { useDirectMedia, type StageFocus } from '@/stores/directMedia'
import type { DirectMediaPipSlot } from '@/types/directMedia'
import DirectMediaLinkStatus from './DirectMediaLinkStatus.vue'
import DirectMediaReactionLayer from './DirectMediaReactionLayer.vue'
import DirectMediaSignal from './DirectMediaSignal.vue'
import DirectMediaVideo from './DirectMediaVideo.vue'
import { useStageTiles } from './stageTiles'
import './directMedia.css'

const NATIVE_PIP_MAIN_MAX = { width: 640, height: 360, intervalMs: 84 }
const NATIVE_PIP_THUMB_MAX = { width: 192, height: 108, intervalMs: 125 }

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
/** 整个共享屏幕工作区收进悬浮小窗：主画面 + 可互换的摄像头小画中画 + 快捷控制。 */
const workspace = computed(() => media.stageFloating && !!media.screenOwner)
const { main: workspaceMain, thumbs: workspaceThumbs } = useStageTiles(media, () => peerName.value)
const title = computed(() => {
  const parts: string[] = []
  if (media.screenOn) parts.push('正在共享屏幕')
  if (media.cameraOn) parts.push('摄像头已开启')
  if (media.micOn && !parts.length) parts.push('麦克风已开启')
  if (!parts.length) {
    parts.push(media.screenOwner === 'peer' ? `正在查看${peerName.value}的屏幕` : `正在观看${peerName.value}`)
  }
  return parts.join(' · ')
})

const preview = computed(() => {
  if (media.peerCameraVisible && media.remoteCamera) return { stream: media.remoteCamera, label: peerName.value, mirrored: false, fit: 'cover' as const }
  if (media.screenOwner === 'peer' && media.remoteScreen) return { stream: media.remoteScreen, label: `${peerName.value}的屏幕`, mirrored: false, fit: 'contain' as const }
  if (media.cameraOn && media.localCamera) return { stream: media.localCamera, label: '我', mirrored: true, fit: 'cover' as const }
  if (media.screenOn && media.localScreen) return { stream: media.localScreen, label: '我的屏幕', mirrored: false, fit: 'contain' as const }
  if (media.peerCameraVisible) return { stream: null, label: peerName.value, mirrored: false, fit: 'cover' as const }
  return null
})

const positionStyle = computed(() =>
  media.pipPosition ? { left: `${media.pipPosition.x}px`, top: `${media.pipPosition.y}px`, right: 'auto', bottom: 'auto' } : undefined,
)

function clampPosition(x: number, y: number) {
  const el = panel.value
  const width = el?.offsetWidth ?? 280
  const height = el?.offsetHeight ?? 200
  const edge = 8
  return {
    x: Math.round(Math.max(edge, Math.min(window.innerWidth - width - edge, x))),
    y: Math.round(Math.max(edge, Math.min(window.innerHeight - height - edge, y))),
  }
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
  media.setPipPosition(clampPosition(event.clientX - drag.dx, event.clientY - drag.dy))
}

function onPointerUp(event: PointerEvent) {
  if (!drag || event.pointerId !== drag.pointerId) return
  ;(event.currentTarget as HTMLElement | null)?.releasePointerCapture?.(event.pointerId)
  drag = null
  dragging.value = false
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
  media.setPipPosition(clampPosition(rect.left + move[0], rect.top + move[1]))
}

function onResize() {
  if (media.pipPosition) media.setPipPosition(clampPosition(media.pipPosition.x, media.pipPosition.y))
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

function toggleWorkspaceCamera() {
  const roomId = media.activeRoomId
  const peer = roomId ? media.peers[roomId] : undefined
  if (media.cameraOn) void media.stopCamera()
  else if (roomId && peer) void media.startCamera(roomId, peer)
}

async function dockWorkspace(fullscreen = false) {
  const roomId = media.activeRoomId
  const needsRoute = !media.surfaceVisible && !!roomId
  media.toggleStageFloating(false)
  media.setLayoutMode('docked')
  if (needsRoute) await router.push({ path: chatRoutePath(), query: { room: roomId } })
  if (fullscreen) media.toggleStageFullscreen(true)
}

function stopWorkspace() {
  if (media.screenOwner === 'me') void media.stopScreenShare()
  else void media.stopAll('user')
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
  if (!media.nativeFloatingPipActive || !stream) {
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
    if (!media.nativeFloatingPipActive || s.token !== runToken || s.inFlight || !s.video || !s.canvas || !s.ctx) return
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
      media.nativeFloatingPipState.mainSource,
      media.nativeFloatingPipState.thumbSource,
      media.remoteScreen,
      media.remoteCamera,
      media.localCamera,
    ] as const,
  ([active, mainSource, thumbSource]) => {
    if (!active) {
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
    :class="{ 'is-dragging': dragging, 'is-workspace': workspace }"
    :style="positionStyle"
    role="region"
    :aria-label="workspace ? '共享屏幕悬浮小窗' : '摄像头与共享屏幕进行中'"
    data-testid="dm-floating-pip"
    :data-mode="workspace ? 'workspace' : 'compact'"
  >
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
      <i class="ri-draggable dm-pip-grip" aria-hidden="true" />
      <span class="dm-pip-lights" aria-hidden="true">
        <span v-if="media.screenOn" class="dm-live-dot is-screen" />
        <span v-if="media.cameraOn" class="dm-live-dot" />
        <span v-if="!media.screenOn && !media.cameraOn" class="dm-live-dot is-watch" />
      </span>
      <strong class="dm-pip-title">{{ title }}</strong>
      <DirectMediaLinkStatus v-if="workspace" tone="dark" align="end" compact />
      <DirectMediaSignal v-else :quality="media.quality" :status="media.connection" :phase="media.linkPhase" tone="dark" align="end" />
    </div>
    <template v-if="workspace">
      <div class="dm-pip-workspace" data-testid="dm-pip-workspace">
        <button
          v-if="workspaceMain"
          type="button"
          class="dm-pip-main"
          :class="{ 'is-swappable': workspaceMain.key !== 'screen' }"
          :aria-label="workspaceMain.key === 'screen' ? `${workspaceMain.label}（主画面）` : '点击切回共享屏幕'"
          :title="workspaceMain.key === 'screen' ? workspaceMain.label : '点击切回共享屏幕'"
          :data-focus="workspaceMain.key"
          data-testid="dm-pip-main"
          @click="workspaceMain.key !== 'screen' && focusTile('screen')"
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
      <p v-if="media.mutedSpeechHint" class="dm-pip-hint" role="status">
        <i class="ri-mic-off-line" aria-hidden="true" />你当前处于静音状态
      </p>
      <div class="dm-pip-actions is-workspace">
        <button
          type="button"
          class="dm-ctl on-dark is-icon"
          :class="{ 'is-active': media.micOn }"
          :aria-pressed="media.micOn"
          :aria-label="media.micOn ? '静音' : '开麦'"
          :title="media.micOn ? '静音' : '默认静音，点击开麦'"
          data-testid="dm-pip-mic"
          @click="media.toggleMicrophone()"
        >
          <i :class="media.micOn ? 'ri-mic-line' : 'ri-mic-off-line'" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="dm-ctl on-dark is-icon"
          :class="{ 'is-active': media.cameraOn }"
          :aria-pressed="media.cameraOn"
          :aria-label="media.cameraOn ? '关闭摄像头' : '开启摄像头'"
          :title="media.cameraOn ? '关闭摄像头' : '开启摄像头'"
          data-testid="dm-pip-camera"
          @click="toggleWorkspaceCamera"
        >
          <i :class="media.cameraOn ? 'ri-video-on-line' : 'ri-video-off-line'" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="dm-ctl on-dark dm-pip-back"
          title="还原停靠到聊天区顶部"
          data-testid="dm-pip-dock"
          @click="dockWorkspace(false)"
        >
          <i class="ri-layout-top-line" aria-hidden="true" />还原停靠
        </button>
        <button
          type="button"
          class="dm-ctl on-dark is-icon"
          aria-label="全屏查看"
          title="全屏查看"
          data-testid="dm-pip-fullscreen"
          @click="dockWorkspace(true)"
        >
          <i class="ri-fullscreen-line" aria-hidden="true" />
        </button>
        <button type="button" class="dm-ctl on-dark is-stop" data-testid="dm-pip-stop-share" @click="stopWorkspace">
          <i class="ri-stop-circle-line" aria-hidden="true" />{{ media.screenOwner === 'me' ? '停止共享' : '退出观看' }}
        </button>
      </div>
    </template>
    <template v-else>
    <div v-if="preview" class="dm-pip-media">
      <DirectMediaVideo
        :stream="preview.stream"
        :label="preview.label"
        :mirrored="preview.mirrored"
        :fit="preview.fit"
        :speaking="preview.label === '我' ? media.speaking.local && media.micOn : media.speaking.remote"
        :mic-on="preview.label === '我' ? media.micOn : !!media.activePeerState?.audioOn"
        :initial="preview.label.slice(0, 1)"
        compact
      />
      <DirectMediaReactionLayer :reactions="media.reactions" />
    </div>
    <p v-if="media.mutedSpeechHint" class="dm-pip-hint" role="status">
      <i class="ri-mic-off-line" aria-hidden="true" />你当前处于静音状态
    </p>
    <div class="dm-pip-actions">
      <button
        type="button"
        class="dm-ctl on-dark is-icon"
        :class="{ 'is-active': media.micOn }"
        :aria-pressed="media.micOn"
        :aria-label="media.micOn ? '静音' : '开麦'"
        :title="media.micOn ? '静音' : '默认静音，点击开麦'"
        data-testid="dm-pip-mic"
        @click="media.toggleMicrophone()"
      >
        <i :class="media.micOn ? 'ri-mic-line' : 'ri-mic-off-line'" aria-hidden="true" />
      </button>
      <button type="button" class="dm-ctl on-dark dm-pip-back" data-testid="dm-pip-back" @click="backToChat">
        <i :class="media.surfaceVisible ? 'ri-layout-top-line' : 'ri-chat-3-line'" aria-hidden="true" />
        {{ media.surfaceVisible ? '停靠回顶栏' : '返回私聊' }}
      </button>
      <button type="button" class="dm-ctl on-dark is-stop" data-testid="dm-pip-stop" @click="stopAll">
        <i class="ri-stop-circle-line" aria-hidden="true" />全部停止
      </button>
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

.dm-pip.is-workspace {
  right: 20px;
  bottom: 88px;
  width: 440px;
}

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
  border-radius: var(--wao-radius-card);
  background: transparent;
  cursor: default;
}

.dm-ui .dm-pip-workspace > button.dm-pip-main.is-swappable[type='button'] {
  cursor: pointer;
}

/* 可互换的摄像头小画面：位于主画面下方的独立缩略条，不遮挡共享画面，多张也不互相碰撞。 */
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
  border-radius: var(--wao-radius-card);
  background: transparent;
  cursor: pointer;
}

.dm-ui .dm-pip-thumbs > button.dm-pip-thumb[type='button']:focus-visible {
  outline: 2px solid var(--wao-dm-pip-text);
  outline-offset: 2px;
}

.dm-pip-thumb:hover :deep(.dm-video),
.dm-pip-thumb:focus-visible :deep(.dm-video) {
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
.dm-pip-thumb:focus-visible .dm-pip-thumb-tip {
  opacity: 1;
}

.dm-pip-workspace :deep(.dm-video) {
  border-color: var(--wao-dm-pip-line);
  box-shadow: none;
}

.dm-pip-actions.is-workspace {
  flex-wrap: wrap;
}

.dm-pip {
  position: fixed;
  right: 20px;
  bottom: 20px;
  z-index: 2600;
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 288px;
  padding: 8px 10px 10px;
  border: 1px solid var(--wao-dm-pip-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-dm-pip-bg);
  box-shadow: var(--wao-dm-pip-shadow);
  color: var(--wao-dm-pip-text);
  font-size: var(--wao-font-caption);
}

.dm-pip-handle {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 28px;
  margin: 0 -4px;
  padding: 0 4px;
  border-radius: var(--wao-radius-control);
  cursor: grab;
  touch-action: none;
  user-select: none;
}

.dm-pip.is-dragging .dm-pip-handle {
  cursor: grabbing;
}

.dm-pip-handle:focus-visible {
  outline: 2px solid var(--wao-dm-pip-text);
  outline-offset: 1px;
}

.dm-pip-grip {
  color: var(--wao-dm-pip-text-2);
  font-size: var(--wao-font-body);
}

.dm-pip-lights {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0 2px;
}

.dm-live-dot.is-watch {
  background: var(--wao-dm-pip-text-2);
  color: var(--wao-dm-pip-text-2);
}

.dm-live-dot.is-watch::after {
  display: none;
}

.dm-pip-title {
  flex: 1;
  overflow: hidden;
  min-width: 0;
  font-size: var(--wao-font-help);
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dm-pip-media {
  position: relative;
  width: 100%;
  aspect-ratio: 16 / 9;
}

.dm-pip-media :deep(.dm-video) {
  border-color: var(--wao-dm-pip-line);
  box-shadow: none;
}

.dm-pip-hint {
  display: flex;
  align-items: center;
  gap: 4px;
  margin: 0;
  padding: 4px 10px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
  font-size: var(--wao-font-caption);
}

.dm-pip-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.dm-ui .dm-pip-actions > button.dm-pip-back[type='button'] {
  flex: 1;
  min-width: 0;
}

@media (max-width: 760px) {
  .dm-pip {
    right: 12px;
    bottom: calc(76px + env(safe-area-inset-bottom, 0px));
    width: min(288px, calc(100vw - 24px));
  }
  .dm-pip.is-workspace {
    right: 12px;
    bottom: calc(76px + env(safe-area-inset-bottom, 0px));
    width: min(440px, calc(100vw - 24px));
  }
}

@media (prefers-reduced-motion: reduce) {
  .dm-pip-thumb-tip {
    transition: none;
  }
}

@media print {
  .dm-pip {
    display: none;
  }
}
</style>
