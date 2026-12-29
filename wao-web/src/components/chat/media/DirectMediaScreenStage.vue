<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { STAGE_ZOOMS, useDirectMedia, type StageFocus, type StageZoom } from '@/stores/directMedia'
import DirectMediaDevicePopover from './DirectMediaDevicePopover.vue'
import DirectMediaLinkStatus from './DirectMediaLinkStatus.vue'
import DirectMediaReactionBar from './DirectMediaReactionBar.vue'
import DirectMediaReactionLayer from './DirectMediaReactionLayer.vue'
import DirectMediaVideo from './DirectMediaVideo.vue'
import { useStageTiles } from './stageTiles'
import './directMedia.css'

const props = defineProps<{ roomId: string; peerName: string }>()
const media = useDirectMedia()
const viewport = ref<HTMLElement>()
const deviceButton = ref<HTMLButtonElement>()
const dragging = ref(false)
let dragStart: { x: number; y: number; panX: number; panY: number; pointerId: number } | null = null

const active = computed(() => media.isActiveRoom(props.roomId))
const owner = computed(() => (active.value ? media.screenOwner : null))
// 整个工作区收进悬浮小窗时释出聊天区，停靠舞台不再渲染。
const show = computed(() => owner.value !== null && !media.stageFloating)
const immersive = computed(() => show.value && media.stageFullscreen)
const peerInitial = computed(() => props.peerName.slice(0, 1))
const { main, thumbs } = useStageTiles(media, () => props.peerName)
const screenFocused = computed(() => media.stageFocus === 'screen')
const title = computed(() =>
  owner.value === 'me'
    ? `你正在共享：${media.screenSourceLabel || '屏幕'}`
    : `${props.peerName}正在共享屏幕`,
)
const screenLabel = computed(() => (owner.value === 'me' ? '我的屏幕' : `${props.peerName}的屏幕`))
const zoomed = computed(() => screenFocused.value && media.stageZoom > 100)
const viewportLabel = computed(() => {
  if (!screenFocused.value) return `${main.value?.label ?? ''}（主画面），点击切回共享屏幕`
  return zoomed.value ? `${screenLabel.value}，可用方向键或拖动查看细节` : screenLabel.value
})
const noticeIcon = computed(() =>
  media.notice?.tone === 'error'
    ? 'ri-error-warning-line'
    : media.notice?.tone === 'warning'
      ? 'ri-alert-line'
      : 'ri-information-line',
)

function setZoom(value: StageZoom) {
  media.setStageZoom(value)
  clampPan(media.stagePan.x, media.stagePan.y)
}

function clampPan(x: number, y: number) {
  const el = viewport.value
  const scale = media.stageZoom / 100
  if (!el || scale <= 1) {
    media.setStagePan(0, 0)
    return
  }
  const maxX = ((scale - 1) * el.clientWidth) / 2
  const maxY = ((scale - 1) * el.clientHeight) / 2
  media.setStagePan(Math.max(-maxX, Math.min(maxX, x)), Math.max(-maxY, Math.min(maxY, y)))
}

function onPointerDown(event: PointerEvent) {
  if (!zoomed.value || event.button !== 0) return
  const el = viewport.value
  el?.setPointerCapture?.(event.pointerId)
  dragStart = {
    x: event.clientX,
    y: event.clientY,
    panX: media.stagePan.x,
    panY: media.stagePan.y,
    pointerId: event.pointerId,
  }
  dragging.value = true
}

function onPointerMove(event: PointerEvent) {
  if (!dragStart || event.pointerId !== dragStart.pointerId) return
  clampPan(dragStart.panX + event.clientX - dragStart.x, dragStart.panY + event.clientY - dragStart.y)
}

function onPointerUp(event: PointerEvent) {
  if (!dragStart || event.pointerId !== dragStart.pointerId) return
  viewport.value?.releasePointerCapture?.(event.pointerId)
  dragStart = null
  dragging.value = false
}

function onKeydown(event: KeyboardEvent) {
  if (!screenFocused.value && (event.key === 'Enter' || event.key === ' ')) {
    event.preventDefault()
    media.setStageFocus('screen')
    return
  }
  if (!zoomed.value) return
  const step = event.shiftKey ? 80 : 32
  const moves: Record<string, [number, number]> = {
    ArrowLeft: [step, 0],
    ArrowRight: [-step, 0],
    ArrowUp: [0, step],
    ArrowDown: [0, -step],
  }
  const move = moves[event.key]
  if (!move) return
  event.preventDefault()
  clampPan(media.stagePan.x + move[0], media.stagePan.y + move[1])
}

function toggleCamera() {
  const peer = media.peers[props.roomId]
  if (media.cameraOn) void media.stopCamera()
  else if (peer) void media.startCamera(props.roomId, peer)
}

function onViewportClick() {
  if (!screenFocused.value) media.setStageFocus('screen')
}

function focusTile(key: StageFocus) {
  media.setStageFocus(key)
}

// 全屏看屏时 Esc 退出；其他浮层已处理的 Esc 不重复响应。
function onWindowKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || !immersive.value) return
  media.toggleStageFullscreen(false)
}

onMounted(() => window.addEventListener('keydown', onWindowKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onWindowKeydown))
</script>

<template>
  <section
    v-if="show"
    class="dm-stage dm-ui"
    :class="{ 'is-immersive': immersive, 'is-drawer-open': immersive && media.chatDrawerOpen }"
    aria-label="共享屏幕"
    data-testid="dm-stage"
  >
    <header class="dm-stage-bar">
      <div class="dm-stage-title">
        <span class="dm-live-dot" :class="owner === 'me' ? 'is-screen' : 'is-peer'" aria-hidden="true" />
        <span class="dm-stage-badge" :title="title">{{ title }}</span>
        <DirectMediaLinkStatus tone="dark" />
      </div>
      <div class="dm-stage-tools">
        <div v-if="screenFocused" class="dm-zoom" role="radiogroup" aria-label="画面缩放">
          <button
            v-for="value in STAGE_ZOOMS"
            :key="value"
            type="button"
            role="radio"
            class="dm-ctl on-dark dm-zoom-option"
            :class="{ 'is-active': media.stageZoom === value }"
            :aria-checked="media.stageZoom === value"
            :data-testid="`dm-zoom-${value}`"
            @click="setZoom(value)"
          >
            {{ value }}%
          </button>
        </div>
        <button
          v-else
          type="button"
          class="dm-ctl on-dark"
          aria-label="当前为摄像头主画面，点击切回共享屏幕"
          title="点击切回共享屏幕"
          data-testid="dm-stage-focus-hint"
          @click="focusTile('screen')"
        >
          <i class="ri-arrow-go-back-line" aria-hidden="true" />
          <span class="dm-tool-label">摄像头主画面 · 点击切回共享屏幕</span>
        </button>
        <button
          type="button"
          class="dm-ctl on-dark"
          :aria-pressed="immersive"
          data-testid="dm-fullscreen"
          @click="media.toggleStageFullscreen()"
        >
          <i :class="immersive ? 'ri-fullscreen-exit-line' : 'ri-fullscreen-line'" aria-hidden="true" />
          <span class="dm-tool-label">{{ immersive ? '退出全屏' : '放大全屏' }}</span>
        </button>
        <button
          type="button"
          class="dm-ctl on-dark"
          aria-label="收起为悬浮小窗（可拖动，切换会话仍保持）"
          title="收起为可拖动的悬浮小窗，释出聊天区"
          data-testid="dm-stage-float"
          @click="media.toggleStageFloating(true)"
        >
          <i class="ri-picture-in-picture-2-line" aria-hidden="true" />
          <span class="dm-tool-label">悬浮小窗</span>
        </button>
        <button
          v-if="immersive"
          type="button"
          class="dm-ctl on-dark"
          :aria-pressed="media.chatDrawerOpen"
          data-testid="dm-chat-drawer"
          @click="media.toggleChatDrawer()"
        >
          <i :class="media.chatDrawerOpen ? 'ri-side-bar-fill' : 'ri-chat-3-line'" aria-hidden="true" />
          <span class="dm-tool-label">{{ media.chatDrawerOpen ? '收起聊天' : '边看边聊' }}</span>
        </button>
        <button
          v-if="owner === 'me'"
          type="button"
          class="dm-ctl on-dark is-stop"
          data-testid="dm-stop-screen"
          @click="media.stopScreenShare()"
        >
          <i class="ri-stop-circle-line" aria-hidden="true" />停止共享
        </button>
      </div>
    </header>

    <div
      v-if="media.notice"
      class="dm-stage-notice"
      :class="`is-${media.notice.tone}`"
      role="alert"
      data-testid="dm-stage-notice"
    >
      <i :class="noticeIcon" aria-hidden="true" />
      <span class="dm-stage-notice-text">{{ media.notice.text }}</span>
      <button
        v-if="media.notice.action === 'open-settings'"
        type="button"
        class="dm-ctl"
        @click="media.runNoticeAction()"
      >
        打开系统设置
      </button>
      <button type="button" class="dm-ctl is-icon" aria-label="关闭提示" title="关闭提示" @click="media.clearNotice()">
        <i class="ri-close-line" aria-hidden="true" />
      </button>
    </div>

    <div class="dm-stage-body" :class="{ 'has-pips': thumbs.length > 0 }">
      <div class="dm-stage-main">
        <div
          ref="viewport"
          class="dm-stage-viewport"
          :class="{ 'is-pannable': zoomed, 'is-dragging': dragging, 'is-swappable': !screenFocused }"
          tabindex="0"
          :role="screenFocused ? undefined : 'button'"
          :aria-label="viewportLabel"
          :title="screenFocused ? undefined : '点击切回共享屏幕'"
          :data-focus="media.stageFocus"
          data-testid="dm-stage-main"
          @pointerdown="onPointerDown"
          @pointermove="onPointerMove"
          @pointerup="onPointerUp"
          @pointercancel="onPointerUp"
          @keydown="onKeydown"
          @click="onViewportClick"
        >
          <DirectMediaVideo
            v-if="main"
            :key="main.key"
            :stream="main.stream"
            :label="main.label"
            :fit="main.fit"
            :mirrored="main.mirrored"
            :show-mic="main.showMic"
            :mic-on="main.micOn"
            :speaking="main.speaking"
            :zoom="screenFocused ? media.stageZoom : 100"
            :pan="screenFocused ? media.stagePan : { x: 0, y: 0 }"
            :initial="main.key === 'screen' ? (owner === 'me' ? '我' : peerInitial) : main.initial"
            :placeholder="main.placeholder"
            @frame="main.key === 'screen' && owner === 'me' && media.setLocalScreenReady(true)"
          />
          <span
            v-if="screenFocused && owner === 'me'"
            class="dm-stage-chip"
            :class="{ 'is-live': media.localScreenReady }"
            data-testid="dm-local-preview-chip"
          >
            <span class="dm-stage-chip-dot" aria-hidden="true" />
            {{ media.localScreenReady ? '本地预览 · 实时' : '正在获取屏幕画面…' }}
          </span>
          <span v-if="!screenFocused" class="dm-stage-swap-tip" aria-hidden="true">
            <i class="ri-arrow-go-back-line" />点击切回共享屏幕
          </span>
        </div>
      </div>
      <div v-if="thumbs.length" class="dm-stage-pips" aria-label="可互换的画面">
        <button
          v-for="tile in thumbs"
          :key="tile.key"
          type="button"
          class="dm-stage-pip"
          :class="`is-${tile.key}`"
          :aria-label="tile.action"
          :title="tile.action"
          :data-testid="`dm-stage-tile-${tile.key}`"
          @click="focusTile(tile.key)"
        >
          <DirectMediaVideo
            :stream="tile.stream"
            :label="tile.label"
            :initial="tile.initial"
            :fit="tile.fit"
            :mirrored="tile.mirrored"
            :show-mic="tile.showMic"
            :speaking="tile.speaking"
            :mic-on="tile.micOn"
            compact
          />
          <span class="dm-stage-pip-tip" aria-hidden="true">
            <i :class="tile.key === 'screen' ? 'ri-arrow-go-back-line' : 'ri-fullscreen-line'" />
            {{ tile.key === 'screen' ? '切回共享屏幕' : '切为主画面' }}
          </span>
        </button>
      </div>
    </div>

    <footer class="dm-stage-dock">
      <div class="dm-stage-dock-side">
        <button
          type="button"
          class="dm-ctl on-dark"
          :class="{ 'is-active': media.micOn }"
          :aria-pressed="media.micOn"
          :title="media.micOn ? '点击静音' : '默认静音，点击开麦'"
          data-testid="dm-stage-mic"
          @click="media.toggleMicrophone()"
        >
          <i :class="media.micOn ? 'ri-mic-line' : 'ri-mic-off-line'" aria-hidden="true" />
          <span class="dm-tool-label">{{ media.micOn ? '静音' : '开麦' }}</span>
        </button>
        <button
          type="button"
          class="dm-ctl on-dark"
          :aria-pressed="media.cameraOn"
          @click="toggleCamera"
        >
          <i :class="media.cameraOn ? 'ri-video-off-line' : 'ri-video-on-line'" aria-hidden="true" />
          <span class="dm-tool-label">{{ media.cameraOn ? '关闭摄像头' : '开启摄像头' }}</span>
        </button>
        <button
          ref="deviceButton"
          type="button"
          class="dm-ctl on-dark is-icon"
          :class="{ 'is-active': media.devicePanelOpen }"
          :aria-expanded="media.devicePanelOpen"
          aria-haspopup="dialog"
          aria-label="切换摄像头、麦克风与扬声器"
          title="切换设备"
          @click="media.setDevicePanel(!media.devicePanelOpen)"
        >
          <i class="ri-equalizer-2-line" aria-hidden="true" />
        </button>
      </div>
      <DirectMediaReactionBar tone="dark" />
      <div class="dm-stage-dock-side is-end">
        <span v-if="media.mutedSpeechHint" class="dm-stage-hint is-warning" role="status" data-testid="dm-stage-muted-hint">
          <i class="ri-mic-off-line" aria-hidden="true" />
          <span>你当前处于静音状态</span>
          <button type="button" class="dm-ctl" @click="media.toggleMicrophone()">开麦</button>
          <button type="button" class="dm-ctl is-icon" aria-label="忽略提醒" title="忽略" @click="media.dismissMutedHint()">
            <i class="ri-close-line" aria-hidden="true" />
          </button>
        </span>
        <span v-else-if="zoomed" class="dm-stage-hint">拖动画面查看细节</span>
      </div>
    </footer>
    <DirectMediaReactionLayer :reactions="media.reactions" />
    <DirectMediaDevicePopover
      v-if="media.devicePanelOpen && deviceButton"
      :anchor="deviceButton"
      @close="media.setDevicePanel(false)"
    />
  </section>
</template>

<style scoped>
.dm-stage {
  position: relative;
  z-index: 3;
  display: flex;
  flex: none;
  flex-direction: column;
  gap: 8px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--wao-dm-stage-line);
  background: var(--wao-dm-stage-bg);
  color: var(--wao-dm-stage-text);
  container: dm-stage / inline-size;
}

.dm-stage.is-immersive {
  position: absolute;
  inset: 0 0 0 0;
  z-index: 20;
  padding: 14px 18px;
  border-bottom: 0;
}

.dm-stage.is-immersive.is-drawer-open {
  right: var(--dm-drawer-width);
  border-right: 1px solid var(--wao-line);
  box-shadow: var(--wao-dm-drawer-shadow);
}

.dm-stage-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.dm-stage-title {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1 1 220px;
}

.dm-live-dot.is-peer {
  background: var(--wao-dm-stage-text-2);
  color: var(--wao-dm-stage-text-2);
}

.dm-live-dot.is-peer::after {
  display: none;
}

.dm-stage-badge {
  overflow: hidden;
  min-width: 0;
  color: var(--wao-dm-stage-text);
  font-size: var(--wao-font-help);
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dm-stage-wait,
.dm-stage-hint {
  color: var(--wao-dm-stage-text-2);
  font-size: var(--wao-font-caption);
  white-space: nowrap;
}

.dm-stage-hint {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.dm-stage-hint.is-warning {
  gap: 6px;
  padding: 2px 4px 2px 10px;
  border: 1px solid var(--wao-warning-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
}

.dm-stage-notice {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 36px;
  padding: 4px 12px;
  border: 1px solid var(--wao-warning-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
  font-size: var(--wao-font-help);
}

.dm-stage-notice.is-error {
  border-color: var(--wao-danger-line);
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
}

.dm-stage-notice.is-info {
  border-color: var(--wao-primary-line);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}

.dm-stage-notice-text {
  flex: 1;
  min-width: 0;
}

.dm-stage-tools {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
}

.dm-zoom {
  display: inline-flex;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--wao-dm-stage-control-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-dm-stage-control-bg);
}

.dm-ui .dm-zoom > button.dm-zoom-option[type='button'] {
  min-height: 22px;
  padding: 0 8px;
  border-color: transparent;
  border-radius: var(--wao-radius-control-inner);
  background: transparent;
  font-variant-numeric: tabular-nums;
}

.dm-ui .dm-zoom > button.dm-zoom-option[type='button']:not(:disabled):hover {
  border-color: transparent;
}

.dm-ui .dm-zoom > button.dm-zoom-option.is-active[type='button'],
.dm-ui .dm-zoom > button.dm-zoom-option.is-active[type='button']:not(:disabled):hover {
  border-color: var(--wao-dm-stage-active-bg);
  background: var(--wao-dm-stage-active-bg);
  color: var(--wao-dm-stage-active-text);
  font-weight: 600;
}

.dm-stage-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
  min-height: 0;
}

.dm-stage-body.has-pips {
  grid-template-columns: minmax(0, 1fr) 168px;
}

.dm-stage-main {
  display: flex;
  justify-content: center;
  min-width: 0;
  min-height: 0;
}

.dm-stage-viewport {
  position: relative;
  overflow: hidden;
  width: min(100%, calc(42vh * 16 / 9));
  aspect-ratio: 16 / 9;
  border-radius: var(--wao-radius-card);
  background: var(--wao-dm-stage-surface);
  box-shadow: var(--wao-dm-stage-shadow);
  touch-action: none;
}

.dm-stage-viewport:focus-visible {
  outline: 2px solid var(--wao-dm-stage-text);
  outline-offset: 2px;
}

.dm-stage-viewport.is-pannable {
  cursor: grab;
}

.dm-stage-viewport.is-dragging {
  cursor: grabbing;
}

.dm-stage-viewport :deep(.dm-video) {
  border-color: var(--wao-dm-stage-line);
  box-shadow: none;
}

.dm-stage-viewport :deep(.dm-video-media) {
  transition: transform 0.16s ease;
}

.dm-stage-viewport.is-dragging :deep(.dm-video-media) {
  transition: none;
}

.dm-stage-pips {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 8px;
}

.dm-stage-pip {
  position: relative;
  width: 168px;
  height: 94px;
}

.dm-ui .dm-stage-pips > button.dm-stage-pip[type='button'] {
  flex: none;
  padding: 0;
  border: 0;
  border-radius: var(--wao-radius-card);
  background: transparent;
  cursor: pointer;
}

.dm-ui .dm-stage-pips > button.dm-stage-pip[type='button']:focus-visible {
  outline: 2px solid var(--wao-dm-stage-text);
  outline-offset: 2px;
}

.dm-stage-pip:hover :deep(.dm-video),
.dm-stage-pip:focus-visible :deep(.dm-video) {
  border-color: var(--wao-dm-stage-text-2);
}

.dm-stage-pip-tip,
.dm-stage-swap-tip {
  position: absolute;
  top: 6px;
  right: 6px;
  z-index: 3;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-dm-label-bg);
  color: var(--wao-dm-label-text);
  font-size: var(--wao-font-caption);
  line-height: 1.5;
  white-space: nowrap;
  pointer-events: none;
  opacity: 0;
  transition: opacity 0.16s ease;
}

.dm-stage-pip:hover .dm-stage-pip-tip,
.dm-stage-pip:focus-visible .dm-stage-pip-tip,
.dm-stage-viewport.is-swappable:hover .dm-stage-swap-tip,
.dm-stage-viewport.is-swappable:focus-visible .dm-stage-swap-tip {
  opacity: 1;
}

.dm-stage-viewport.is-swappable {
  cursor: pointer;
}

.dm-stage-chip {
  position: absolute;
  top: 8px;
  left: 8px;
  z-index: 3;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 10px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-dm-label-bg);
  color: var(--wao-dm-label-text);
  font-size: var(--wao-font-caption);
  line-height: 1.5;
  pointer-events: none;
}

.dm-stage-chip-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--wao-dm-stage-text-2);
}

.dm-stage-chip.is-live .dm-stage-chip-dot {
  background: var(--wao-dm-live-screen);
}

.dm-stage-dock {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  align-items: center;
  gap: 10px;
  padding: 6px 8px;
  border: 1px solid var(--wao-dm-stage-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-dm-stage-surface);
}

.dm-stage-dock-side {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.dm-stage-dock-side.is-end {
  justify-content: flex-end;
}

/* 全屏看屏：舞台撑满工作区，聊天作为右侧抽屉。 */
.dm-stage.is-immersive .dm-stage-body {
  flex: 1;
}

.dm-stage.is-immersive .dm-stage-main {
  align-items: center;
  container-type: size;
}

.dm-stage.is-immersive .dm-stage-viewport {
  width: min(100cqw, calc(100cqh * 16 / 9));
}

.dm-stage.is-immersive .dm-stage-body.has-pips {
  grid-template-columns: minmax(0, 1fr) 208px;
}

.dm-stage.is-immersive .dm-stage-pip {
  width: 208px;
  height: 117px;
}

@container dm-stage (max-width: 680px) {
  .dm-stage-body.has-pips {
    grid-template-columns: minmax(0, 1fr);
  }
  .dm-stage-pips {
    position: absolute;
    right: 22px;
    bottom: 64px;
    z-index: 4;
    flex-direction: row;
  }
  .dm-stage-pip {
    width: 112px;
    height: 63px;
  }
  .dm-tool-label {
    display: none;
  }
  .dm-stage-dock {
    grid-template-columns: auto auto;
    justify-content: space-between;
  }
  .dm-stage-dock-side.is-end {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .dm-stage-viewport :deep(.dm-video-media),
  .dm-stage-pip-tip,
  .dm-stage-swap-tip {
    transition: none;
  }
}
</style>
