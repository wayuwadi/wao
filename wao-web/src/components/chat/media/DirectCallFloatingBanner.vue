<script setup lang="ts">
import { computed, onBeforeUnmount, watch } from 'vue'
import { useRouter } from 'vue-router'
import { formatDirectCallAction, useDirectCallAlerts } from '@/stores/directCallAlerts'
import { useDirectMedia, type DirectMediaPeer } from '@/stores/directMedia'
import { useSessionStore } from '@/stores/session'

const alerts = useDirectCallAlerts()
const directMedia = useDirectMedia()
const session = useSessionStore()
const router = useRouter()

function chatRoutePath(): string {
  const current = router.currentRoute?.value
  if (current?.name === 'communication-window' || current?.path === '/communication/window') {
    return '/communication/window'
  }
  return '/communication'
}

alerts.setJoinHandler(async (roomId: string, peer: DirectMediaPeer) => {
  await router.push({ path: chatRoutePath(), query: { room: roomId } })
  await directMedia.watchPeer(roomId, peer)
})

watch(
  () => [router.currentRoute?.value?.name, router.currentRoute?.value?.path] as const,
  ([name, path]) => {
    const isChat =
      name === 'communication' ||
      name === 'communication-window' ||
      (typeof path === 'string' && path.startsWith('/communication'))
    alerts.setOnChatPage(isChat)
  },
  { immediate: true },
)

watch(
  () => directMedia.lastStateEvent,
  (ev) => {
    if (!ev) return
    alerts.processRoomStateEvent(ev.roomId, ev.state)
  },
)

watch(
  () => directMedia.surfaces.slice(),
  (visibleRooms) => {
    const current = alerts.bannerAlert
    if (current && visibleRooms.includes(current.roomId)) {
      alerts.hideBanner()
    }
  },
)

watch(
  () => session.readOwner,
  (next, previous) => {
    if (previous && next !== previous) alerts.reset()
  },
)

onBeforeUnmount(() => {
  alerts.setJoinHandler(null)
})

const current = computed(() => alerts.bannerAlert)
const actionText = computed(() => (current.value ? formatDirectCallAction(current.value.mode) : ''))
</script>

<template>
  <Transition name="dc-banner-slide">
    <div
      v-if="current"
      class="dc-cross-banner"
      role="status"
      aria-live="polite"
      data-tauri-drag-region="false"
      data-testid="dm-cross-page-banner"
    >
      <span class="dc-banner-dot" aria-hidden="true" />
      <span class="dc-banner-icon" aria-hidden="true">
        <svg
          v-if="current.mode === 'screen'"
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.75"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <rect x="3" y="4.5" width="18" height="12.5" rx="2" />
          <path d="M8.5 20h7M12 17v3" />
        </svg>
        <svg
          v-else-if="current.mode === 'video'"
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.75"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <rect x="3.5" y="6.5" width="12.5" height="11" rx="2.2" />
          <path d="M16 10l4.5-2.5v9L16 14" />
        </svg>
        <svg
          v-else
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.75"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path
            d="M6.5 4.5h3l1.3 3.4-1.8 1.4a11 11 0 0 0 5.7 5.7l1.4-1.8 3.4 1.3v3a1.7 1.7 0 0 1-1.8 1.7A14.5 14.5 0 0 1 4.8 6.3 1.7 1.7 0 0 1 6.5 4.5z"
          />
        </svg>
      </span>
      <span class="dc-banner-text">
        <strong class="dc-banner-peer">{{ current.peer.name }}</strong>
        <span>{{ actionText }}</span>
      </span>
      <button
        type="button"
        class="dc-banner-join"
        data-testid="dm-banner-join"
        @click="alerts.joinAlert(current)"
      >
        一键加入
      </button>
      <button
        type="button"
        class="dc-banner-dismiss"
        aria-label="忽略本次通话提醒"
        title="忽略"
        data-testid="dm-banner-dismiss"
        @click="alerts.dismissBanner()"
      >
        忽略
      </button>
    </div>
  </Transition>
</template>

<style scoped>
.dc-cross-banner {
  position: fixed;
  top: 14px;
  left: 50%;
  z-index: 2600;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  max-width: calc(100vw - 24px);
  min-height: 40px;
  padding: 5px 8px 5px 14px;
  border: 1px solid var(--wao-dm-call-banner-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-dm-call-banner-bg);
  color: var(--wao-dm-call-banner-text);
  box-shadow: var(--wao-dm-call-banner-shadow);
  font-size: var(--wao-font-help);
  line-height: 1.35;
  transform: translateX(-50%);
}

.dc-banner-dot {
  position: relative;
  display: inline-block;
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--wao-dm-live-camera);
  color: var(--wao-dm-live-camera);
}

.dc-banner-dot::after {
  content: '';
  position: absolute;
  inset: -3px;
  border: 1.5px solid currentColor;
  border-radius: 50%;
  opacity: 0;
  animation: dcBannerPulse 1.8s ease-out infinite;
}

.dc-banner-icon {
  display: inline-flex;
  flex: none;
  align-items: center;
  color: var(--wao-dm-call-live-text);
}

.dc-banner-text {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.dc-banner-peer {
  font-weight: 600;
  color: var(--wao-dm-call-banner-text);
}

.dc-banner-join {
  flex: none;
  min-height: 28px;
  padding: 0 12px;
  border: 0;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-dm-call-join-bg);
  color: var(--wao-dm-call-join-text);
  font-family: inherit;
  font-size: var(--wao-font-caption);
  font-weight: 600;
  line-height: 1;
  cursor: pointer;
  transition: background-color 0.16s ease;
}

.dc-banner-join:hover {
  background: var(--wao-dm-call-join-hover);
}

.dc-banner-join:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}

.dc-banner-dismiss {
  flex: none;
  min-height: 28px;
  padding: 0 8px;
  border: 0;
  border-radius: var(--wao-radius-pill);
  background: transparent;
  color: var(--wao-dm-call-banner-sub);
  font-family: inherit;
  font-size: var(--wao-font-caption);
  font-weight: 500;
  line-height: 1;
  cursor: pointer;
  transition:
    background-color 0.16s ease,
    color 0.16s ease;
}

.dc-banner-dismiss:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-dm-call-banner-text);
}

.dc-banner-dismiss:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}

.dc-banner-slide-enter-active,
.dc-banner-slide-leave-active {
  transition:
    opacity 0.22s ease,
    transform 0.22s ease;
}

.dc-banner-slide-enter-from,
.dc-banner-slide-leave-to {
  opacity: 0;
  transform: translate(-50%, -12px);
}

@keyframes dcBannerPulse {
  0% {
    opacity: 0.72;
    transform: scale(0.7);
  }
  100% {
    opacity: 0;
    transform: scale(1.65);
  }
}

@media (prefers-reduced-motion: reduce) {
  .dc-banner-dot::after {
    animation: none;
  }
  .dc-banner-slide-enter-active,
  .dc-banner-slide-leave-active {
    transition: none;
  }
}
</style>
