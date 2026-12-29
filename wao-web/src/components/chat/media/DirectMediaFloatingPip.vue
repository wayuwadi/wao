<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useDirectMedia } from '@/stores/directMedia'
import DirectMediaReactionLayer from './DirectMediaReactionLayer.vue'
import DirectMediaSignal from './DirectMediaSignal.vue'
import DirectMediaVideo from './DirectMediaVideo.vue'
import './directMedia.css'

const media = useDirectMedia()
const router = useRouter()
const panel = ref<HTMLElement>()
const audio = ref<HTMLAudioElement>()
const dragging = ref(false)
let drag: { pointerId: number; dx: number; dy: number } | null = null

const peerName = computed(() => media.activePeer?.name ?? '对方')
const title = computed(() => {
  const parts: string[] = []
  if (media.screenOn) parts.push('正在共享屏幕')
  if (media.cameraOn) parts.push('摄像头已开启')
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
  if (roomId) void router.push({ path: '/communication', query: { room: roomId } })
}

function stopAll() {
  void media.stopAll('user')
}

async function bindAudio() {
  await nextTick()
  const el = audio.value
  if (!el) return
  if (el.srcObject !== media.remoteAudio) el.srcObject = media.remoteAudio
  const sink = media.selectedDevices.speaker
  const target = el as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }
  if (sink && typeof target.setSinkId === 'function') await target.setSinkId(sink).catch(() => undefined)
  if (media.remoteAudio) void el.play?.()?.catch?.(() => undefined)
}

watch(() => [media.remoteAudio, media.selectedDevices.speaker] as const, () => void bindAudio())

onMounted(() => window.addEventListener('resize', onResize))
onBeforeUnmount(() => window.removeEventListener('resize', onResize))
</script>

<template>
  <audio v-if="media.remoteAudio" ref="audio" class="dm-audio-sink" autoplay aria-hidden="true" />
  <aside
    v-if="media.showFloatingPip"
    ref="panel"
    class="dm-pip dm-ui"
    :class="{ 'is-dragging': dragging }"
    :style="positionStyle"
    role="region"
    aria-label="摄像头与共享屏幕进行中"
    data-testid="dm-floating-pip"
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
      <DirectMediaSignal :quality="media.quality" :status="media.connection" tone="dark" align="end" />
    </div>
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
}

@media print {
  .dm-pip {
    display: none;
  }
}
</style>
