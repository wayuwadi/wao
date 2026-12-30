<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useToastHost } from '@/composables/toast'
import { useDailyRitualsStore } from '@/stores/dailyRituals'
import { formatDirectCallAction, useDirectCallAlerts } from '@/stores/directCallAlerts'
import { useDirectMedia, type DirectMediaPeer } from '@/stores/directMedia'
import { useSessionStore } from '@/stores/session'

type BannerPlacement = 'top-center' | 'top-right' | 'bottom-center'

interface BoxRect {
  left: number
  right: number
  top: number
  bottom: number
}

const DEFAULT_TOP_PX = 12
const TOP_RIGHT_TOP_PX = 8
const TOP_RIGHT_OFFSET_PX = 56
const BOTTOM_OFFSET_PX = 48
const TOAST_CLEARANCE_PX = 58
const FALLBACK_WIDTH_PX = 360
const FALLBACK_HEIGHT_PX = 40
const WIDE_VIEWPORT_MIN_PX = 900
const TOP_OBSTACLE_ZONE_PX = 136
const COLLISION_PAD_PX = 6

const alerts = useDirectCallAlerts()
const directMedia = useDirectMedia()
const session = useSessionStore()
const toastHost = useToastHost()
const rituals = useDailyRitualsStore()
const router = useRouter()

const bannerEl = ref<HTMLElement>()
const placement = ref<BannerPlacement>('top-center')
const topOffsetPx = ref(DEFAULT_TOP_PX)
const rightOffsetPx = ref(TOP_RIGHT_OFFSET_PX)
const bottomOffsetPx = ref(BOTTOM_OFFSET_PX)
let measureRafId: number | null = null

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

function rectsOverlap(a: BoxRect, b: BoxRect, pad = COLLISION_PAD_PX): boolean {
  return (
    a.left - pad < b.right &&
    a.right + pad > b.left &&
    a.top - pad < b.bottom &&
    a.bottom + pad > b.top
  )
}

function collectTopObstacles(bannerNode: HTMLElement | undefined): BoxRect[] {
  if (typeof document === 'undefined') return []
  const selector = [
    'input:not([type="hidden"])',
    'textarea',
    'select',
    '[contenteditable="true"]',
    '[role="search"]',
    '[role="textbox"]',
    '[data-testid="daily-ritual-capsule"]',
    '.toast-host .toast',
    'header button',
    'header a',
  ].join(', ')
  const obstacles: BoxRect[] = []
  for (const el of document.querySelectorAll<HTMLElement>(selector)) {
    if (bannerNode && bannerNode.contains(el)) continue
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) continue
    if (rect.top >= TOP_OBSTACLE_ZONE_PX || rect.bottom <= 0) continue
    obstacles.push({
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
    })
  }
  return obstacles
}

function measurePlacement() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return
  const vw = window.innerWidth || 1440
  const node = bannerEl.value
  const measured = node?.getBoundingClientRect()
  const bw = measured && measured.width > 0 ? Math.ceil(measured.width) : FALLBACK_WIDTH_PX
  const bh = measured && measured.height > 0 ? Math.ceil(measured.height) : FALLBACK_HEIGHT_PX
  const obstacles = collectTopObstacles(node)

  let centerTop = toastHost.items.length > 0 ? TOAST_CLEARANCE_PX : DEFAULT_TOP_PX
  const ritualNode = document.querySelector<HTMLElement>('[data-testid="daily-ritual-capsule"]')
  if (ritualNode) {
    const rr = ritualNode.getBoundingClientRect()
    if (rr.width > 0 && rr.height > 0 && rr.top >= 0 && rr.bottom < TOP_OBSTACLE_ZONE_PX) {
      centerTop = Math.max(centerTop, Math.ceil(rr.bottom) + 8)
    }
  }

  const topCenterBox: BoxRect = {
    left: vw / 2 - bw / 2,
    right: vw / 2 + bw / 2,
    top: centerTop,
    bottom: centerTop + bh,
  }
  const hasTopCenterCollision =
    obstacles.some((ob) => rectsOverlap(topCenterBox, ob)) ||
    Boolean(rituals.activeRitualId) ||
    toastHost.items.length > 0

  if (!hasTopCenterCollision && vw >= bw + 24) {
    placement.value = 'top-center'
    topOffsetPx.value = centerTop
    return
  }

  if (vw >= WIDE_VIEWPORT_MIN_PX) {
    const topRightBox: BoxRect = {
      left: vw - TOP_RIGHT_OFFSET_PX - bw,
      right: vw - TOP_RIGHT_OFFSET_PX,
      top: TOP_RIGHT_TOP_PX,
      bottom: TOP_RIGHT_TOP_PX + bh,
    }
    const hasTopRightCollision =
      topRightBox.left < 16 || obstacles.some((ob) => rectsOverlap(topRightBox, ob))
    if (!hasTopRightCollision) {
      placement.value = 'top-right'
      topOffsetPx.value = TOP_RIGHT_TOP_PX
      rightOffsetPx.value = TOP_RIGHT_OFFSET_PX
      return
    }
  }

  placement.value = 'bottom-center'
  bottomOffsetPx.value = BOTTOM_OFFSET_PX
}

function scheduleMeasure() {
  if (typeof window === 'undefined') return
  if (typeof window.requestAnimationFrame !== 'function') {
    measurePlacement()
    return
  }
  if (measureRafId !== null) return
  measureRafId = window.requestAnimationFrame(() => {
    measureRafId = null
    measurePlacement()
  })
}

watch(
  () => [router.currentRoute?.value?.name, router.currentRoute?.value?.path] as const,
  ([name, path]) => {
    const isChat =
      name === 'communication' ||
      name === 'communication-window' ||
      (typeof path === 'string' && path.startsWith('/communication'))
    alerts.setOnChatPage(isChat)
    if (!isChat && alerts.bannerAlert) {
      void nextTick(scheduleMeasure)
    }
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
  [() => alerts.bannerAlert, () => toastHost.items.length, () => rituals.activeRitualId],
  ([active]) => {
    if (active) {
      void nextTick(() => {
        measurePlacement()
        scheduleMeasure()
      })
    }
  },
  { immediate: true },
)

watch(
  () => session.readOwner,
  (next, previous) => {
    if (previous && next !== previous) alerts.reset()
  },
)

onMounted(() => {
  if (alerts.bannerAlert) measurePlacement()
  if (typeof window !== 'undefined') {
    window.addEventListener('resize', scheduleMeasure)
  }
})

onBeforeUnmount(() => {
  alerts.setJoinHandler(null)
  if (typeof window !== 'undefined') {
    window.removeEventListener('resize', scheduleMeasure)
    if (measureRafId !== null && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(measureRafId)
      measureRafId = null
    }
  }
})

const current = computed(() => alerts.bannerAlert)
const actionText = computed(() => (current.value ? formatDirectCallAction(current.value.mode) : ''))
const bannerStyle = computed(() => {
  if (placement.value === 'top-right') {
    return {
      '--dc-banner-top': `${topOffsetPx.value}px`,
      '--dc-banner-right': `${rightOffsetPx.value}px`,
    }
  }
  if (placement.value === 'bottom-center') {
    return {
      '--dc-banner-bottom': `${bottomOffsetPx.value}px`,
    }
  }
  return {
    '--dc-banner-top': `${topOffsetPx.value}px`,
  }
})
</script>

<template>
  <Transition name="dc-banner-slide">
    <div
      v-if="current"
      ref="bannerEl"
      class="dc-cross-banner"
      :class="`is-${placement}`"
      :style="bannerStyle"
      :data-placement="placement"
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
        <strong class="dc-banner-peer" :title="current.peer.name" data-testid="dm-banner-peer">
          {{ current.peer.name }}
        </strong>
        <span class="dc-banner-action" data-testid="dm-banner-action">{{ actionText }}</span>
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
  z-index: 2650;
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
}

.dc-cross-banner.is-top-center {
  top: var(--dc-banner-top, 12px);
  left: 50%;
  transform: translateX(-50%);
}

.dc-cross-banner.is-top-right {
  top: var(--dc-banner-top, 8px);
  right: var(--dc-banner-right, 56px);
  left: auto;
  transform: none;
}

.dc-cross-banner.is-bottom-center {
  bottom: var(--dc-banner-bottom, 48px);
  left: 50%;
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
}

.dc-banner-peer {
  display: inline-block;
  max-width: 120px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
  color: var(--wao-dm-call-banner-text);
}

.dc-banner-action {
  flex: none;
  white-space: nowrap;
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
