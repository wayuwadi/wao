<script setup lang="ts">
import { computed, onBeforeUnmount, watch } from 'vue'
import { useDirectMedia, type DirectMediaPeer } from '@/stores/directMedia'
import './directMedia.css'

const props = defineProps<{ roomId: string; peer: DirectMediaPeer; visible: boolean }>()
const media = useDirectMedia()

watch(
  () => [props.visible, props.roomId, props.peer.memberId, props.peer.name] as const,
  ([visible, roomId], previous) => {
    const previousRoom = previous?.[1]
    if (previousRoom && previousRoom !== roomId) media.detachSurface(previousRoom)
    if (visible) media.attachSurface(roomId, { ...props.peer })
    else media.detachSurface(roomId)
  },
  { immediate: true },
)

onBeforeUnmount(() => media.detachSurface(props.roomId))

const active = computed(() => media.isActiveRoom(props.roomId))
const cameraOn = computed(() => active.value && media.cameraOn)
const screenOn = computed(() => active.value && media.screenOn)
const screenOnlyActive = computed(() => screenOn.value && !cameraOn.value)
const audioOnlyActive = computed(
  () =>
    active.value &&
    !media.anyCamera &&
    !media.screenOn &&
    !media.screenOwner &&
    (media.explicitAudioOnly || media.micOn || media.hasPeerActiveMedia),
)
const invite = computed(() => media.peerInvite(props.roomId))
const showCollapsedChip = computed(
  () => active.value && media.anyCamera && !media.screenOwner && media.companionCollapsed && media.layoutMode === 'docked',
)

const cameraLabel = computed(() => (cameraOn.value ? '关闭我的摄像头' : '开启摄像头（默认静音）'))

function toggleCamera() {
  if (cameraOn.value) void media.stopCamera()
  else void media.startCamera(props.roomId, { ...props.peer })
}

function stopScreen() {
  void media.stopScreenShare()
}

function watchPeer() {
  void media.watchPeer(props.roomId, { ...props.peer })
}
</script>

<template>
  <div
    class="dm-topbar dm-ui"
    :class="{ 'has-invite': invite.camera || invite.screen }"
    data-tauri-drag-region="false"
    role="group"
    aria-label="摄像头与共享屏幕"
    data-testid="dm-topbar"
  >
    <div
      v-if="invite.screen"
      class="dm-invite is-screen"
      role="status"
      data-testid="dm-invite-screen"
    >
      <span class="dm-live-dot is-screen" aria-hidden="true" />
      <span class="dm-invite-text">对方正在共享屏幕</span>
      <button type="button" class="dm-invite-action" :disabled="!!media.busy" @click="watchPeer">查看</button>
    </div>
    <div
      v-else-if="invite.camera"
      class="dm-invite is-camera"
      role="status"
      data-testid="dm-invite-camera"
    >
      <span class="dm-live-dot" aria-hidden="true" />
      <span class="dm-invite-text">对方已开启摄像头</span>
      <button type="button" class="dm-invite-action" :disabled="!!media.busy" @click="watchPeer">观看</button>
      <span class="dm-invite-sep" aria-hidden="true" />
      <button type="button" class="dm-invite-action is-secondary" :disabled="!!media.busy" @click="toggleCamera">开启我的</button>
    </div>

    <button
      v-if="showCollapsedChip"
      type="button"
      class="dm-chip"
      title="展开伴随画面"
      aria-label="展开伴随画面"
      data-testid="dm-expand-companion"
      @click="media.toggleCompanion(false)"
    >
      <span class="dm-live-dot" aria-hidden="true" />
      <span class="dm-chip-text">伴随中</span>
      <i class="ri-arrow-down-s-line" aria-hidden="true" />
    </button>

    <div
      v-if="audioOnlyActive"
      class="dm-audio-pill"
      role="status"
      aria-label="纯语音通话进行中"
      data-testid="dm-audio-only-bar"
    >
      <span class="dm-audio-pill-dot" aria-hidden="true" />
      <span class="dm-audio-pill-status">{{ media.micOn ? '语音通话中' : '语音通话中 · 已静音' }}</span>
      <span class="dm-audio-pill-divider" aria-hidden="true" />
      <div class="dm-audio-pill-actions">
        <button
          type="button"
          class="dm-audio-pill-btn"
          :aria-pressed="!media.micOn"
          data-testid="dm-audio-bar-mic"
          @click="media.toggleMicrophone()"
        >
          <i :class="media.micOn ? 'ri-mic-line' : 'ri-mic-off-line'" aria-hidden="true" />
          {{ media.micOn ? '静音' : '开麦' }}
        </button>
        <button
          type="button"
          class="dm-audio-pill-btn is-hangup"
          data-testid="dm-audio-bar-hangup"
          @click="media.stopAll('user')"
        >
          <i class="ri-phone-fill dm-hangup-glyph" aria-hidden="true" />
          挂断
        </button>
      </div>
    </div>

    <div
      v-if="screenOnlyActive"
      class="dm-screen-chip"
      role="status"
      aria-label="正在共享屏幕"
      data-testid="dm-screen-active-chip"
    >
      <span class="dm-live-dot is-screen" aria-hidden="true" />
      <span class="dm-chip-text">共享中</span>
      <button
        v-if="media.stageFloating"
        type="button"
        class="dm-screen-chip-action"
        title="展开共享屏幕画面"
        aria-label="展开共享屏幕画面"
        data-testid="dm-screen-expand"
        @click="media.toggleStageFloating(false)"
      >
        展开
      </button>
      <span v-if="media.stageFloating" class="dm-invite-sep" aria-hidden="true" />
      <button
        type="button"
        class="dm-screen-chip-action is-stop"
        :disabled="media.busy === 'screen'"
        title="停止共享屏幕"
        aria-label="停止共享屏幕"
        data-testid="dm-screen-stop"
        @click="stopScreen"
      >
        停止
      </button>
    </div>

    <button
      type="button"
      class="dm-camera-btn"
      :class="{ 'is-camera-on': cameraOn }"
      :aria-pressed="cameraOn"
      :title="cameraLabel"
      :aria-label="cameraLabel"
      :disabled="media.busy === 'camera'"
      data-testid="dm-camera-toggle"
      @click="toggleCamera"
    >
      <span v-if="cameraOn" class="dm-live-dot" aria-hidden="true" />
      <i class="ri-video-on-line" :class="{ 'dm-camera-live-icon': cameraOn }" aria-hidden="true" />
      <span class="dm-camera-label">{{ cameraOn ? '摄像头中' : '摄像头' }}</span>
    </button>
  </div>
</template>

<style scoped>
.dm-topbar {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 6px;
  min-width: 0;
  white-space: nowrap;
}

.dm-invite {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 28px;
  padding: 0 4px 0 10px;
  border: 1px solid var(--wao-dm-camera-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-dm-camera-bg);
  color: var(--wao-dm-camera-text);
  font-size: var(--wao-font-caption);
  font-weight: 500;
}

.dm-invite.is-screen {
  border-color: var(--wao-primary-line);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}

.dm-invite.is-screen .dm-live-dot {
  background: var(--wao-primary);
  color: var(--wao-primary);
}

.dm-invite-text {
  overflow: hidden;
  min-width: 0;
  text-overflow: ellipsis;
}

.dm-ui .dm-invite > button.dm-invite-action[type='button'] {
  min-height: 22px;
  padding: 0 8px;
  border: 0;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-card);
  color: inherit;
  font-family: inherit;
  font-size: var(--wao-font-caption);
  font-weight: 600;
  cursor: pointer;
}

.dm-ui .dm-invite > button.dm-invite-action[type='button']:not(:disabled):hover {
  background: var(--wao-bg-hover);
  color: inherit;
}

.dm-ui .dm-invite > button.dm-invite-action[type='button']:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: 1px;
}

.dm-invite-sep {
  width: 1px;
  height: 12px;
  margin: 0 -2px;
  background: currentColor;
  opacity: 0.28;
}

.dm-ui > button.dm-chip[type='button'] {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 28px;
  padding: 0 8px 0 10px;
  border: 1px solid var(--wao-dm-camera-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-dm-camera-bg);
  color: var(--wao-dm-camera-text);
  font-family: inherit;
  font-size: var(--wao-font-caption);
  font-weight: 600;
  cursor: pointer;
}

.dm-ui > button.dm-chip[type='button']:not(:disabled):hover {
  border-color: var(--wao-dm-camera-text);
  color: var(--wao-dm-camera-text);
}

.dm-ui > button.dm-chip[type='button']:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}

.dm-audio-pill {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 30px;
  padding: 4px 5px 4px 10px;
  border: 1px solid var(--wao-dm-audio-bar-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-dm-audio-bar-bg);
  color: var(--wao-dm-audio-bar-text);
  box-shadow: var(--wao-dm-audio-bar-shadow);
  font-size: var(--wao-font-caption);
  font-weight: 600;
}

.dm-audio-pill-dot {
  position: relative;
  display: inline-block;
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--wao-dm-audio-bar-dot);
  color: var(--wao-dm-audio-bar-dot);
}

.dm-audio-pill-dot::after {
  content: '';
  position: absolute;
  inset: -3px;
  border: 1.5px solid currentColor;
  border-radius: 50%;
  opacity: 0;
  animation: dmLivePulse 1.8s ease-out infinite;
}

.dm-audio-pill-status {
  white-space: nowrap;
  line-height: 1;
}

.dm-audio-pill-divider {
  flex: none;
  width: 1px;
  height: 12px;
  background: var(--wao-dm-audio-bar-divider);
}

.dm-audio-pill-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.dm-ui .dm-audio-pill .dm-audio-pill-actions > button.dm-audio-pill-btn[type='button'] {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 20px;
  padding: 0 8px;
  border: 1px solid var(--wao-dm-audio-bar-btn-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-dm-audio-bar-btn-bg);
  color: var(--wao-dm-audio-bar-btn-text);
  font-family: inherit;
  font-size: var(--wao-font-caption);
  font-weight: 600;
  line-height: 1;
  cursor: pointer;
  transition:
    background-color 0.16s ease,
    border-color 0.16s ease;
}

.dm-ui .dm-audio-pill .dm-audio-pill-actions > button.dm-audio-pill-btn[type='button']:not(:disabled):hover {
  background: var(--wao-dm-audio-bar-btn-hover);
  color: var(--wao-dm-audio-bar-btn-text);
}

.dm-ui .dm-audio-pill .dm-audio-pill-actions > button.dm-audio-pill-btn.is-hangup[type='button'] {
  border-color: var(--wao-dm-audio-bar-hangup-line);
  background: var(--wao-dm-audio-bar-hangup-bg);
  color: var(--wao-dm-audio-bar-hangup-text);
}

.dm-ui .dm-audio-pill .dm-audio-pill-actions > button.dm-audio-pill-btn.is-hangup[type='button']:not(:disabled):hover {
  background: var(--wao-dm-audio-bar-hangup-hover);
  color: var(--wao-dm-audio-bar-hangup-text);
}

.dm-ui .dm-audio-pill .dm-audio-pill-actions > button.dm-audio-pill-btn[type='button']:focus-visible {
  outline: 2px solid var(--wao-dm-audio-bar-text);
  outline-offset: 1px;
}

.dm-hangup-glyph {
  display: inline-block;
  transform: rotate(135deg);
}

.dm-screen-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 4px 0 10px;
  border: 1px solid var(--wao-dm-screen-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-dm-screen-bg);
  color: var(--wao-dm-screen-text);
  font-size: var(--wao-font-caption);
  font-weight: 600;
}

.dm-ui .dm-screen-chip > button.dm-screen-chip-action[type='button'] {
  min-height: 22px;
  padding: 0 8px;
  border: 0;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-card);
  color: inherit;
  font-family: inherit;
  font-size: var(--wao-font-caption);
  font-weight: 600;
  cursor: pointer;
}

.dm-ui .dm-screen-chip > button.dm-screen-chip-action[type='button']:not(:disabled):hover {
  background: var(--wao-bg-hover);
  color: inherit;
}

.dm-ui .dm-screen-chip > button.dm-screen-chip-action.is-stop[type='button'] {
  background: var(--wao-dm-stop-bg);
  color: var(--wao-dm-on-stop);
}

.dm-ui .dm-screen-chip > button.dm-screen-chip-action.is-stop[type='button']:not(:disabled):hover {
  background: var(--wao-dm-stop-hover);
  color: var(--wao-dm-on-stop);
}

.dm-ui .dm-screen-chip > button.dm-screen-chip-action[type='button']:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: 1px;
}

.dm-ui > button.dm-camera-btn[type='button'] {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 30px;
  padding: 0 11px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-family: inherit;
  font-size: var(--wao-font-caption);
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color 0.16s ease,
    border-color 0.16s ease,
    color 0.16s ease;
}

.dm-ui > button.dm-camera-btn[type='button'] > i {
  font-size: var(--wao-font-body);
  line-height: 1;
}

.dm-ui > button.dm-camera-btn[type='button']:not(:disabled):hover {
  background: var(--wao-bg-hover);
  border-color: var(--wao-line-strong);
  color: var(--wao-text);
}

.dm-ui > button.dm-camera-btn[type='button']:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}

.dm-ui > button.dm-camera-btn.is-camera-on[type='button'],
.dm-ui > button.dm-camera-btn.is-camera-on[type='button']:not(:disabled):hover {
  border-color: var(--wao-dm-camera-line);
  background: var(--wao-dm-camera-bg);
  color: var(--wao-dm-camera-text);
  font-weight: 600;
}

.dm-camera-live-icon {
  display: none;
}

/* 出现对方开启提示且顶栏较窄时，摄像头入口先收为图标，优先保证会话名称与在线状态完整可读。 */
@container water-heading (max-width: 960px) {
  .dm-topbar.has-invite .dm-camera-label {
    display: none;
  }
  .dm-topbar.has-invite .dm-camera-live-icon {
    display: inline-block;
  }
  .dm-ui.dm-topbar.has-invite > button.dm-camera-btn[type='button'] {
    padding: 0 9px;
  }
}

@container water-heading (max-width: 860px) {
  .dm-chip-text {
    display: none;
  }
}

@container water-heading (max-width: 560px) {
  .dm-camera-label {
    display: none;
  }
  .dm-camera-live-icon {
    display: inline-block;
  }
  .dm-ui > button.dm-camera-btn[type='button'] {
    gap: 4px;
    padding: 0 8px;
  }
}

@container water-heading (max-width: 600px) {
  .dm-invite-text,
  .dm-invite-sep,
  .dm-ui .dm-invite > button.dm-invite-action.is-secondary[type='button'] {
    display: none;
  }
}

@media (pointer: coarse) {
  .dm-ui > button.dm-camera-btn[type='button'],
  .dm-screen-chip,
  .dm-invite,
  .dm-ui > button.dm-chip[type='button'] {
    min-height: 36px;
    height: 36px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .dm-ui > button.dm-camera-btn[type='button'],
  .dm-ui .dm-audio-pill .dm-audio-pill-actions > button.dm-audio-pill-btn[type='button'] {
    transition: none;
  }
  .dm-audio-pill-dot::after {
    animation: none;
  }
}
</style>
