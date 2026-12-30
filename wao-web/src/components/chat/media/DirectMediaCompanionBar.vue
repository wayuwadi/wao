<script setup lang="ts">
import { computed, ref } from 'vue'
import { useDirectMedia, type DirectMediaPeer } from '@/stores/directMedia'
import DirectMediaDevicePopover from './DirectMediaDevicePopover.vue'
import DirectMediaLinkStatus from './DirectMediaLinkStatus.vue'
import DirectMediaReactionBar from './DirectMediaReactionBar.vue'
import DirectMediaReactionLayer from './DirectMediaReactionLayer.vue'
import DirectMediaVideo from './DirectMediaVideo.vue'
import './directMedia.css'

const props = defineProps<{ roomId: string; peerName: string; peer?: DirectMediaPeer }>()
const media = useDirectMedia()
const deviceButton = ref<HTMLButtonElement>()

const active = computed(() => media.isActiveRoom(props.roomId))
const peerState = computed(() => media.peerStateFor(props.roomId))
const showStrip = computed(
  () =>
    active.value &&
    media.anyCamera &&
    !media.screenOwner &&
    media.layoutMode === 'docked' &&
    !media.companionCollapsed,
)
const showNotice = computed(
  () => !!media.notice && (active.value || media.surfaces.includes(props.roomId)) && !media.screenOwner,
)
const showMutedHint = computed(() => active.value && media.mutedSpeechHint && !media.screenOwner)
const showStandaloneMutedHint = computed(() => showMutedHint.value && !showStrip.value)
const peerInitial = computed(() => props.peerName.slice(0, 1))

const statusText = computed(() => {
  if (media.connection === 'reconnecting' || media.connection === 'failed') return ''
  if (media.cameraOn && media.peerCameraVisible) return '互相伴随中'
  if (media.cameraOn) return peerState.value?.watching ? `${props.peerName}正在观看` : `等待${props.peerName}观看`
  return `正在观看${props.peerName}`
})
const isLinkAlert = computed(
  () => media.linkPhase === 'nat-failed' || media.linkPhase === 'failed' || media.linkPhase === 'disconnected',
)
const liveDotTone = computed<'error' | 'reconnecting' | 'live'>(() => {
  if (media.linkPhase === 'nat-failed' || media.linkPhase === 'failed' || media.linkPhase === 'disconnected') return 'error'
  if (media.linkPhase === 'reconnecting') return 'reconnecting'
  return 'live'
})
const peerTilePlaceholder = computed(() => {
  if (media.linkPhase === 'nat-failed' || media.linkPhase === 'failed' || media.linkPhase === 'disconnected') return '连接失败'
  if (media.linkPhase === 'reconnecting') return '重新连接中…'
  return '正在接通画面…'
})
const tilesFocus = computed(() =>
  media.focusPeer && media.peerCameraVisible ? 'peer' : media.focusMine && media.cameraOn ? 'mine' : null,
)

const noticeIcon = computed(() =>
  media.notice?.tone === 'error' ? 'ri-error-warning-line' : media.notice?.tone === 'warning' ? 'ri-alert-line' : 'ri-information-line',
)

const screenShareLabel = computed(() => (media.screenOn ? '停止共享屏幕' : '共享屏幕'))

function toggleScreenShare() {
  if (media.screenOn) {
    void media.stopScreenShare()
    return
  }
  const peer = props.peer ?? media.peers[props.roomId] ?? media.activePeer ?? undefined
  void media.startScreenShare(props.roomId, peer)
}

function toggleCamera() {
  if (media.cameraOn) {
    void media.stopCamera()
    return
  }
  const peer = props.peer ?? media.peers[props.roomId] ?? media.activePeer ?? undefined
  void media.startCamera(props.roomId, peer)
}

function hangup() {
  void media.stopAll('user')
}
</script>

<template>
  <div v-if="showNotice || showMutedHint || showStrip" class="dm-companion-wrap dm-ui">
    <div
      v-if="showNotice && media.notice"
      class="dm-notice"
      :class="`is-${media.notice.tone}`"
      role="alert"
      data-testid="dm-notice"
    >
      <i :class="noticeIcon" aria-hidden="true" />
      <span class="dm-notice-text">{{ media.notice.text }}</span>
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

    <div
      v-if="showStandaloneMutedHint"
      class="dm-muted-banner"
      role="status"
      data-testid="dm-muted-hint"
    >
      <i class="ri-mic-off-line" aria-hidden="true" />
      <span class="dm-muted-banner-text">你当前处于静音状态 · 点击开麦</span>
      <button type="button" class="dm-ctl" @click="media.toggleMicrophone()">开麦</button>
      <button type="button" class="dm-ctl is-icon" aria-label="忽略提醒" title="忽略" @click="media.dismissMutedHint()">
        <i class="ri-close-line" aria-hidden="true" />
      </button>
    </div>

    <section
      v-if="showStrip"
      class="dm-companion"
      aria-label="伴随画面"
      data-testid="dm-companion"
    >
      <div class="dm-companion-stage">
        <div
          class="dm-tiles"
          :class="{ 'is-focus': tilesFocus === 'peer', 'is-focus-mine': tilesFocus === 'mine' }"
        >
          <button
            v-if="media.peerCameraVisible"
            type="button"
            class="dm-tile is-peer"
            :aria-pressed="media.focusPeer"
            :aria-label="media.focusPeer ? '还原并排画面' : `点击切换为主画面：${peerName}的摄像头`"
            :title="media.focusPeer ? '还原并排画面' : '点击放大对方画面'"
            data-testid="dm-peer-tile"
            @click="media.toggleFocusPeer()"
          >
            <DirectMediaVideo
              :stream="media.remoteCamera"
              :label="peerName"
              :initial="peerInitial"
              :speaking="media.speaking.remote"
              :mic-on="!!peerState?.audioOn"
              :placeholder="peerTilePlaceholder"
            />
            <span class="dm-tile-zoom" aria-hidden="true">
              <i :class="media.focusPeer ? 'ri-contract-left-right-line' : 'ri-fullscreen-line'" />
            </span>
          </button>
          <div v-if="media.cameraOn" class="dm-tile is-mine">
            <button
              type="button"
              class="dm-tile-surface"
              :aria-pressed="media.focusMine"
              :aria-label="media.focusMine ? '还原并排画面' : '点击切换为主画面：我的摄像头'"
              :title="media.focusMine ? '还原并排画面' : '点击放大我的画面'"
              data-testid="dm-mine-tile"
              @click="media.toggleFocusMine()"
            >
              <DirectMediaVideo
                :stream="media.localCamera"
                label="我"
                initial="我"
                mirrored
                :speaking="media.speaking.local && media.micOn"
                :mic-on="media.micOn"
              />
              <span class="dm-tile-zoom" aria-hidden="true">
                <i :class="media.focusMine ? 'ri-contract-left-right-line' : 'ri-fullscreen-line'" />
              </span>
            </button>
            <button
              type="button"
              class="dm-tile-share-btn"
              :class="{ 'is-active': media.screenOn }"
              :aria-pressed="media.screenOn"
              :aria-label="screenShareLabel"
              :title="media.screenOn ? '停止共享屏幕' : '共享屏幕（需要选择屏幕或窗口）'"
              :disabled="media.busy === 'screen'"
              data-testid="dm-camera-screen-toggle"
              @click.stop="toggleScreenShare"
            >
              <span v-if="media.screenOn" class="dm-live-dot is-screen" aria-hidden="true" />
              <i class="ri-computer-line" aria-hidden="true" />
              <span class="dm-tile-share-label">{{ media.screenOn ? '停止共享' : '共享屏幕' }}</span>
            </button>
          </div>
        </div>
        <DirectMediaReactionLayer :reactions="media.reactions" />
        <div v-if="showMutedHint" class="dm-muted-hint" role="status" data-testid="dm-muted-hint">
          <i class="ri-mic-off-line" aria-hidden="true" />
          <span>你当前处于静音状态 · 点击开麦</span>
          <button type="button" class="dm-ctl" @click="media.toggleMicrophone()">开麦</button>
          <button type="button" class="dm-ctl is-icon" aria-label="忽略提醒" title="忽略" @click="media.dismissMutedHint()">
            <i class="ri-close-line" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div class="dm-companion-bar" :class="{ 'has-link-alert': isLinkAlert }">
        <div class="dm-companion-status">
          <span
            v-if="media.cameraOn || liveDotTone !== 'live'"
            class="dm-live-dot"
            :class="{ 'is-error': liveDotTone === 'error', 'is-reconnecting': liveDotTone === 'reconnecting' }"
            :data-state="liveDotTone"
            data-testid="dm-companion-live-dot"
            aria-hidden="true"
          />
          <span v-if="statusText" class="dm-companion-status-text">{{ statusText }}</span>
          <DirectMediaLinkStatus tooltip-placement="above" />
        </div>
        <DirectMediaReactionBar class="dm-companion-reactions" />
        <div class="dm-companion-actions">
          <button
            type="button"
            class="dm-ctl"
            :class="{ 'is-active': media.micOn }"
            :aria-pressed="media.micOn"
            :title="media.micOn ? '点击静音' : '默认静音，点击开麦'"
            :disabled="media.busy === 'microphone'"
            data-testid="dm-mic-toggle"
            @click="media.toggleMicrophone()"
          >
            <i :class="media.micOn ? 'ri-mic-line' : 'ri-mic-off-line'" aria-hidden="true" />
            <span class="dm-action-label">{{ media.micOn ? '静音' : '开麦' }}</span>
          </button>
          <button
            type="button"
            class="dm-ctl"
            :class="{ 'is-active': media.cameraOn }"
            :aria-pressed="media.cameraOn"
            :title="media.cameraOn ? '关闭摄像头（保持通话）' : '开启摄像头'"
            :disabled="media.busy === 'camera'"
            data-testid="dm-stop-camera"
            @click="toggleCamera"
          >
            <i :class="media.cameraOn ? 'ri-video-off-line' : 'ri-video-on-line'" aria-hidden="true" />
            <span class="dm-action-label">{{ media.cameraOn ? '关闭摄像头' : '开启摄像头' }}</span>
          </button>
          <button
            ref="deviceButton"
            type="button"
            class="dm-ctl is-icon"
            :class="{ 'is-active': media.devicePanelOpen }"
            :aria-expanded="media.devicePanelOpen"
            aria-haspopup="dialog"
            aria-label="切换摄像头、麦克风与扬声器"
            title="切换设备"
            @click="media.setDevicePanel(!media.devicePanelOpen)"
          >
            <i class="ri-equalizer-2-line" aria-hidden="true" />
          </button>
          <button
            type="button"
            class="dm-ctl is-icon"
            aria-label="切换为角落悬浮小窗"
            title="切到角落小窗"
            data-testid="dm-to-corner"
            @click="media.setLayoutMode('corner')"
          >
            <i class="ri-picture-in-picture-2-line" aria-hidden="true" />
          </button>
          <button
            type="button"
            class="dm-ctl is-icon"
            aria-label="收起伴随画面"
            title="收起到顶栏"
            data-testid="dm-collapse"
            @click="media.toggleCompanion(true)"
          >
            <i class="ri-arrow-up-s-line" aria-hidden="true" />
          </button>
          <button
            type="button"
            class="dm-ctl is-stop"
            title="挂断并结束通话"
            data-testid="dm-hangup"
            @click="hangup"
          >
            <i class="ri-phone-fill" aria-hidden="true" />
            <span class="dm-action-label">挂断</span>
          </button>
        </div>
      </div>
      <DirectMediaDevicePopover
        v-if="media.devicePanelOpen && deviceButton"
        :anchor="deviceButton"
        @close="media.setDevicePanel(false)"
      />
    </section>
  </div>
</template>

<style scoped>
.dm-companion-wrap {
  position: relative;
  z-index: 10;
  display: flex;
  flex: none;
  flex-direction: column;
  border-bottom: 1px solid var(--wao-line);
  background: var(--wao-dm-strip-bg);
}

.dm-notice {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 40px;
  padding: 6px 16px;
  border-bottom: 1px solid var(--wao-warning-line);
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
  font-size: var(--wao-font-help);
}

.dm-notice.is-error {
  border-bottom-color: var(--wao-danger-line);
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
}

.dm-notice.is-info {
  border-bottom-color: var(--wao-primary-line);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}

.dm-notice:last-child {
  border-bottom: 0;
}

.dm-notice-text {
  flex: 1;
  min-width: 0;
}

.dm-muted-banner {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 38px;
  padding: 5px 16px;
  border-bottom: 1px solid var(--wao-warning-line);
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
  font-size: var(--wao-font-help);
}

.dm-muted-banner:last-child {
  border-bottom: 0;
}

.dm-muted-banner-text {
  flex: 1;
  min-width: 0;
}

.dm-companion {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 16px 8px;
  container: dm-companion / inline-size;
}

.dm-companion-stage {
  position: relative;
  display: flex;
  justify-content: center;
}

.dm-tiles {
  display: flex;
  align-items: flex-end;
  justify-content: center;
  gap: 12px;
  min-width: 0;
}

.dm-tile {
  position: relative;
  width: 224px;
  height: 126px;
  flex: none;
  transition:
    width 0.2s ease,
    height 0.2s ease;
}

.dm-ui .dm-tiles > button.dm-tile[type='button'],
.dm-ui .dm-tiles .dm-tile > button.dm-tile-surface[type='button'] {
  padding: 0;
  border: 0;
  border-radius: var(--wao-radius-card);
  background: transparent;
  cursor: zoom-in;
}

.dm-ui .dm-tiles .dm-tile > button.dm-tile-surface[type='button'] {
  position: relative;
  display: block;
  width: 100%;
  height: 100%;
}

.dm-ui .dm-tiles > button.dm-tile[type='button']:focus-visible,
.dm-ui .dm-tiles .dm-tile > button.dm-tile-surface[type='button']:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 3px;
}

.dm-tiles.is-focus > .dm-tile.is-peer {
  width: 356px;
  height: 200px;
}

.dm-ui .dm-tiles.is-focus > button.dm-tile[type='button'],
.dm-ui .dm-tiles.is-focus .dm-tile > button.dm-tile-surface[type='button'] {
  cursor: zoom-out;
}

.dm-tiles.is-focus > .dm-tile.is-mine {
  width: 160px;
  height: 90px;
}

.dm-tiles.is-focus-mine > .dm-tile.is-mine {
  width: 356px;
  height: 200px;
}

.dm-tiles.is-focus-mine > .dm-tile.is-peer {
  width: 160px;
  height: 90px;
}

.dm-ui .dm-tiles.is-focus-mine .dm-tile.is-mine > button.dm-tile-surface[type='button'] {
  cursor: zoom-out;
}

.dm-tile.is-mine :deep(.dm-video-label) {
  max-width: calc(100% - 104px);
}

.dm-ui .dm-tile.is-mine > button.dm-tile-share-btn[type='button'] {
  position: absolute;
  right: 6px;
  bottom: 6px;
  z-index: 3;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 24px;
  padding: 0 8px;
  border: 1px solid var(--wao-dm-stage-control-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-media-overlay-bg);
  color: var(--wao-media-overlay-fg);
  font-family: inherit;
  font-size: var(--wao-font-caption);
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  backdrop-filter: blur(8px);
  transition:
    background-color 0.16s ease,
    border-color 0.16s ease,
    color 0.16s ease;
}

.dm-ui .dm-tile.is-mine > button.dm-tile-share-btn[type='button'] > i {
  font-size: var(--wao-font-caption);
  line-height: 1;
}

.dm-ui .dm-tile.is-mine > button.dm-tile-share-btn[type='button']:not(:disabled):hover {
  border-color: var(--wao-dm-stage-text-2);
  background: var(--wao-media-overlay-hover);
  color: var(--wao-media-overlay-fg);
}

.dm-ui .dm-tile.is-mine > button.dm-tile-share-btn[type='button']:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}

.dm-ui .dm-tile.is-mine > button.dm-tile-share-btn[type='button']:disabled {
  opacity: 0.6;
  cursor: default;
}

.dm-ui .dm-tile.is-mine > button.dm-tile-share-btn.is-active[type='button'] {
  border-color: var(--wao-dm-stop-bg);
  background: var(--wao-dm-stop-bg);
  color: var(--wao-dm-on-stop);
}

.dm-ui .dm-tile.is-mine > button.dm-tile-share-btn.is-active[type='button']:not(:disabled):hover {
  border-color: var(--wao-dm-stop-hover);
  background: var(--wao-dm-stop-hover);
  color: var(--wao-dm-on-stop);
}

.dm-tile-zoom {
  position: absolute;
  top: 6px;
  right: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  background: var(--wao-dm-label-bg);
  color: var(--wao-dm-label-text);
  font-size: var(--wao-font-caption);
  opacity: 0;
  transition: opacity 0.16s ease;
}

.dm-tile:hover .dm-tile-zoom,
.dm-tile:focus-visible .dm-tile-zoom {
  opacity: 1;
}

.dm-muted-hint {
  position: absolute;
  top: 6px;
  left: 50%;
  z-index: 7;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 4px 4px 4px 12px;
  border: 1px solid var(--wao-warning-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
  box-shadow: var(--wao-shadow-pop);
  font-size: var(--wao-font-help);
  white-space: nowrap;
  transform: translateX(-50%);
}

.dm-companion-bar {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  align-items: center;
  gap: 12px;
  min-height: 32px;
}

.dm-companion-bar.has-link-alert {
  grid-template-columns: minmax(0, 1fr) auto;
  row-gap: 8px;
}

.dm-companion-bar.has-link-alert .dm-companion-status {
  grid-column: 1 / -1;
  width: 100%;
}

.dm-companion-bar.has-link-alert .dm-companion-reactions {
  grid-column: 1;
  grid-row: 2;
  justify-self: start;
}

.dm-companion-bar.has-link-alert .dm-companion-actions {
  grid-column: 2;
  grid-row: 2;
}

.dm-companion-status {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
}

.dm-companion-status-text {
  overflow: hidden;
  min-width: 0;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dm-companion-actions {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
}

@container dm-companion (max-width: 780px) {
  .dm-companion-bar:not(.has-link-alert) {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }
}

@container dm-companion (max-width: 640px) {
  .dm-tile {
    width: 168px;
    height: 94px;
  }
  .dm-tiles.is-focus > .dm-tile.is-peer {
    width: 260px;
    height: 146px;
  }
  .dm-tiles.is-focus > .dm-tile.is-mine,
  .dm-tiles.is-focus-mine > .dm-tile.is-peer {
    width: 120px;
    height: 68px;
  }
  .dm-tiles.is-focus > .dm-tile.is-mine .dm-tile-share-label {
    display: none;
  }
  .dm-ui .dm-tiles.is-focus > .dm-tile.is-mine > button.dm-tile-share-btn[type='button'] {
    width: 24px;
    padding: 0;
  }
  .dm-tiles.is-focus > .dm-tile.is-mine :deep(.dm-video-label) {
    max-width: calc(100% - 42px);
  }
  .dm-tiles.is-focus-mine > .dm-tile.is-mine {
    width: 260px;
    height: 146px;
  }
  .dm-companion-bar:not(.has-link-alert) {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
  }
  .dm-companion-bar:not(.has-link-alert) .dm-companion-reactions {
    grid-column: 1 / -1;
    grid-row: 2;
    justify-self: center;
  }
  .dm-action-label {
    display: none;
  }
}

@container dm-companion (max-width: 420px) {
  .dm-tile {
    width: 140px;
    height: 79px;
  }
  .dm-tile.is-mine .dm-tile-share-label {
    display: none;
  }
  .dm-ui .dm-tile.is-mine > button.dm-tile-share-btn[type='button'] {
    width: 24px;
    padding: 0;
  }
  .dm-tile.is-mine :deep(.dm-video-label) {
    max-width: calc(100% - 42px);
  }
}

@media (prefers-reduced-motion: reduce) {
  .dm-tile,
  .dm-tile-zoom,
  .dm-ui .dm-tile.is-mine > button.dm-tile-share-btn[type='button'] {
    transition: none;
  }
}
</style>
