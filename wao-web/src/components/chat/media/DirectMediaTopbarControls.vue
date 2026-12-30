<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import WaoPopover from '@/components/ui/WaoPopover.vue'
import { useDirectMedia, type DirectMediaPeer } from '@/stores/directMedia'
import './directMedia.css'

const props = defineProps<{ roomId: string; peer: DirectMediaPeer; visible: boolean }>()
const media = useDirectMedia()
const menuOpen = ref(false)
const menuTrigger = ref<HTMLButtonElement>()

watch(
  () => [props.visible, props.roomId, props.peer.memberId, props.peer.name] as const,
  ([visible, roomId], previous) => {
    const previousRoom = previous?.[1]
    if (previousRoom && previousRoom !== roomId) {
      menuOpen.value = false
      media.detachSurface(previousRoom)
    }
    if (visible) media.attachSurface(roomId, { ...props.peer })
    else {
      menuOpen.value = false
      media.detachSurface(roomId)
    }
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
const liveInRoom = computed(() => active.value || !!media.roomLiveCallMode(props.roomId))
const invite = computed(() => media.peerInvite(props.roomId))
const hasAnyInvite = computed(() => invite.value.screen || invite.value.camera || invite.value.audio)
const showCollapsedChip = computed(
  () => active.value && media.anyCamera && !media.screenOwner && media.companionCollapsed && media.layoutMode === 'docked',
)

const triggerTitle = computed(() => {
  if (screenOn.value) return '正在共享屏幕 · 点击切换通话方式'
  if (cameraOn.value) return '正在视频通话 · 点击切换通话方式'
  if (audioOnlyActive.value) return '正在语音通话 · 点击切换通话方式'
  return '发起语音 / 视频 / 共享屏幕'
})

function toggleMenu() {
  menuOpen.value = !menuOpen.value
}

function startAudio() {
  menuOpen.value = false
  if (active.value && !cameraOn.value && !screenOn.value && media.micOn) {
    void media.toggleMicrophone()
    return
  }
  void media.startAudioCall(props.roomId, { ...props.peer })
}

function toggleCamera() {
  menuOpen.value = false
  if (cameraOn.value) void media.stopCamera()
  else void media.startCamera(props.roomId, { ...props.peer })
}

function toggleScreen() {
  menuOpen.value = false
  if (screenOn.value) void media.stopScreenShare()
  else void media.startScreenShare(props.roomId, { ...props.peer })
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
    :class="{ 'has-invite': hasAnyInvite }"
    data-tauri-drag-region="false"
    role="group"
    aria-label="语音、视频通话与共享屏幕"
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
    <div
      v-else-if="invite.audio"
      class="dm-invite is-audio"
      role="status"
      data-testid="dm-invite-audio"
    >
      <span class="dm-live-dot" aria-hidden="true" />
      <span class="dm-invite-text">对方正在语音通话</span>
      <button type="button" class="dm-invite-action" :disabled="!!media.busy" @click="watchPeer">加入</button>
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

    <!-- 微信风 20×20 单色线框复合通话图标（左侧听筒 + 右上角迷你摄像机） -->
    <button
      ref="menuTrigger"
      type="button"
      class="dm-call-icon-btn"
      :class="{ 'is-open': menuOpen, 'is-live': liveInRoom }"
      aria-haspopup="menu"
      :aria-expanded="menuOpen"
      aria-label="语音、视频通话与共享屏幕"
      :title="triggerTitle"
      data-testid="dm-call-menu-trigger"
      @click.stop="toggleMenu"
    >
      <svg
        class="dm-call-compound-svg"
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.65"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path
          d="M5.5 4.5h3l1.4 3.6-1.9 1.4a11.2 11.2 0 0 0 6.5 6.5l1.4-1.9 3.6 1.4v3a1.8 1.8 0 0 1-1.9 1.8A15.4 15.4 0 0 1 3.7 6.4 1.8 1.8 0 0 1 5.5 4.5z"
        />
        <rect x="13.5" y="4.2" width="6.2" height="4.6" rx="1.2" />
        <path d="M19.7 5.7l2.1-1.1v3.8l-2.1-1.1" />
      </svg>
      <span v-if="liveInRoom" class="dm-call-icon-dot" aria-hidden="true" />
    </button>

    <WaoPopover
      v-if="menuOpen && menuTrigger"
      :anchor="menuTrigger"
      width="156px"
      :offset="6"
      class="dm-call-popover"
      data-testid="dm-call-menu"
      @close="menuOpen = false"
    >
      <div class="dm-call-menu-list" role="menu" aria-label="发起通话方式">
        <button
          type="button"
          role="menuitem"
          class="dm-call-menu-item"
          :class="{ 'is-active': audioOnlyActive }"
          :disabled="media.busy === 'microphone'"
          data-testid="dm-menu-audio"
          @click="startAudio"
        >
          <svg
            width="17"
            height="17"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.7"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path
              d="M6.5 4.5h3l1.3 3.4-1.8 1.4a11 11 0 0 0 5.7 5.7l1.4-1.8 3.4 1.3v3a1.7 1.7 0 0 1-1.8 1.7A14.5 14.5 0 0 1 4.8 6.3 1.7 1.7 0 0 1 6.5 4.5z"
            />
          </svg>
          <span class="dm-call-menu-label">语音通话</span>
          <span v-if="audioOnlyActive" class="dm-call-menu-active-dot" aria-hidden="true" />
        </button>

        <button
          type="button"
          role="menuitem"
          class="dm-call-menu-item"
          :class="{ 'is-active': cameraOn }"
          :disabled="media.busy === 'camera'"
          data-testid="dm-menu-video"
          @click="toggleCamera"
        >
          <svg
            width="17"
            height="17"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.7"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <rect x="3.5" y="6.5" width="12.5" height="11" rx="2.2" />
            <path d="M16 10l4.5-2.5v9L16 14" />
          </svg>
          <span class="dm-call-menu-label">视频通话</span>
          <span v-if="cameraOn" class="dm-call-menu-active-dot" aria-hidden="true" />
        </button>

        <button
          type="button"
          role="menuitem"
          class="dm-call-menu-item"
          :class="{ 'is-active': screenOn }"
          :disabled="media.busy === 'screen'"
          data-testid="dm-menu-screen"
          @click="toggleScreen"
        >
          <svg
            width="17"
            height="17"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.7"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <rect x="3" y="4.5" width="18" height="12.5" rx="2" />
            <path d="M8.5 20h7M12 17v3" />
          </svg>
          <span class="dm-call-menu-label">共享屏幕</span>
          <span v-if="screenOn" class="dm-call-menu-active-dot is-screen" aria-hidden="true" />
        </button>
      </div>
    </WaoPopover>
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

/* 微信风极轻单色线框复合通话按钮 */
.dm-ui > button.dm-call-icon-btn[type='button'] {
  position: relative;
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-2);
  cursor: pointer;
  transition:
    background-color 0.16s ease,
    border-color 0.16s ease,
    color 0.16s ease;
}

.dm-ui > button.dm-call-icon-btn[type='button']:not(:disabled):hover,
.dm-ui > button.dm-call-icon-btn.is-open[type='button'] {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.dm-ui > button.dm-call-icon-btn.is-live[type='button'],
.dm-ui > button.dm-call-icon-btn.is-live[type='button']:not(:disabled):hover {
  border-color: var(--wao-dm-call-live-line);
  background: var(--wao-dm-call-live-bg);
  color: var(--wao-dm-call-live-text);
}

.dm-ui > button.dm-call-icon-btn[type='button']:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}

.dm-call-icon-dot {
  position: absolute;
  top: 4px;
  right: 4px;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--wao-dm-live-camera);
}

/* 极简 3 项直达轻菜单（挂载于 WaoPopover 顶层，显式定义文字与按钮外观） */
.dm-call-menu-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

button.dm-call-menu-item[type='button'] {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 36px;
  padding: 0 10px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text);
  font-family: inherit;
  font-size: var(--wao-font-help);
  font-weight: 500;
  line-height: 1.4;
  text-align: left;
  cursor: pointer;
  transition:
    background-color 0.14s ease,
    color 0.14s ease;
}

button.dm-call-menu-item[type='button'] > svg {
  flex: none;
  color: var(--wao-text-2);
}

button.dm-call-menu-item[type='button']:not(:disabled):hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

button.dm-call-menu-item[type='button']:not(:disabled):hover > svg {
  color: var(--wao-text);
}

button.dm-call-menu-item.is-active[type='button'] {
  background: var(--wao-dm-call-live-bg);
  color: var(--wao-dm-call-live-text);
  font-weight: 600;
}

button.dm-call-menu-item.is-active[type='button'] > svg {
  color: var(--wao-dm-call-live-text);
}

button.dm-call-menu-item[type='button']:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: -2px;
}

button.dm-call-menu-item[type='button']:disabled {
  opacity: 0.56;
  cursor: default;
}

.dm-call-menu-label {
  flex: 1;
  min-width: 0;
}

.dm-call-menu-active-dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--wao-dm-live-camera);
}

.dm-call-menu-active-dot.is-screen {
  background: var(--wao-dm-live-screen);
}

@container water-heading (max-width: 860px) {
  .dm-chip-text {
    display: none;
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
  .dm-ui > button.dm-call-icon-btn[type='button'] {
    width: 36px;
    height: 36px;
  }
  .dm-screen-chip,
  .dm-invite,
  .dm-ui > button.dm-chip[type='button'] {
    min-height: 36px;
    height: 36px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .dm-ui > button.dm-call-icon-btn[type='button'],
  .dm-ui .dm-audio-pill .dm-audio-pill-actions > button.dm-audio-pill-btn[type='button'],
  button.dm-call-menu-item[type='button'] {
    transition: none;
  }
  .dm-audio-pill-dot::after {
    animation: none;
  }
}
</style>
