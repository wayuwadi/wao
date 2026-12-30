<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { DirectCallMode, DirectCallStatus, MessageMeta } from '@/api/conversations'
import { useDirectMedia, type DirectMediaPeer } from '@/stores/directMedia'

const props = defineProps<{
  meta: MessageMeta
  roomId: string
  mine: boolean
  peer: DirectMediaPeer | null
  fallbackBody?: string
}>()

const media = useDirectMedia()
const now = ref(Date.now())
let timer: ReturnType<typeof setInterval> | undefined

const mode = computed<DirectCallMode>(() => {
  if (props.meta.mode === 'screen' || props.meta.mode === 'video' || props.meta.mode === 'audio') {
    return props.meta.mode
  }
  return 'video'
})

const status = computed<DirectCallStatus>(() => {
  if (props.meta.status === 'active' || props.meta.status === 'ended' || props.meta.status === 'canceled') {
    return props.meta.status
  }
  return 'ended'
})

const isLive = computed(() => status.value === 'active')

function stopTicker() {
  if (timer !== undefined) {
    clearInterval(timer)
    timer = undefined
  }
}

watch(
  isLive,
  (live) => {
    stopTicker()
    if (live) {
      now.value = Date.now()
      timer = setInterval(() => {
        now.value = Date.now()
      }, 1000)
    }
  },
  { immediate: true },
)

onBeforeUnmount(stopTicker)

function formatDuration(sec: number): string {
  const safe = Math.max(0, Math.floor(sec))
  const m = String(Math.floor(safe / 60)).padStart(2, '0')
  const s = String(safe % 60).padStart(2, '0')
  return `${m}:${s}`
}

const liveDurationSec = computed(() => {
  const startedAt = typeof props.meta.startedAt === 'number' && props.meta.startedAt > 0
    ? props.meta.startedAt
    : null
  if (!startedAt) return 0
  return Math.max(0, Math.floor((now.value - startedAt) / 1000))
})

const labelText = computed(() => {
  if (status.value === 'active') {
    const prefix =
      mode.value === 'screen'
        ? '共享屏幕中'
        : mode.value === 'video'
          ? '视频通话中'
          : '语音通话中'
    return `${prefix} ${formatDuration(liveDurationSec.value)}`
  }
  if (status.value === 'canceled') {
    return '已取消'
  }
  const sec =
    typeof props.meta.durationSec === 'number' && Number.isFinite(props.meta.durationSec)
      ? props.meta.durationSec
      : 0
  const mmss = formatDuration(sec)
  if (mode.value === 'screen') return `共享屏幕 ${mmss}`
  if (props.meta.peerJoined) return `通话时长 ${mmss}`
  if (mode.value === 'video') return `伴随视频 ${mmss}`
  return `伴随语音 ${mmss}`
})

const alreadyJoined = computed(
  () => media.isActiveRoom(props.roomId) && (media.hasLocalActiveMedia || media.watching),
)

const showJoinButton = computed(
  () => isLive.value && !props.mine && !alreadyJoined.value && !!props.peer,
)

function joinCall() {
  if (!props.peer) return
  void media.watchPeer(props.roomId, { ...props.peer })
}
</script>

<template>
  <div
    class="dc-bubble"
    :class="{ 'is-live': isLive, 'is-canceled': status === 'canceled', 'is-mine': mine }"
    :data-call-status="status"
    :data-call-mode="mode"
    data-testid="direct-call-bubble"
  >
    <span v-if="isLive" class="dc-live-dot" aria-hidden="true" />
    <span class="dc-label wao-tabular" data-testid="direct-call-bubble-label">{{ labelText }}</span>
    <span class="dc-icon" aria-hidden="true">
      <svg
        v-if="mode === 'screen'"
        width="17"
        height="17"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.7"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <rect x="3" y="4.5" width="18" height="12.5" rx="2" />
        <path d="M8.5 20h7M12 17v3" />
      </svg>
      <svg
        v-else-if="mode === 'video'"
        width="17"
        height="17"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.7"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <rect x="3.5" y="6.5" width="12.5" height="11" rx="2.2" />
        <path d="M16 10l4.5-2.5v9L16 14" />
      </svg>
      <svg
        v-else
        width="17"
        height="17"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.7"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <path
          d="M6.5 4.5h3l1.3 3.4-1.8 1.4a11 11 0 0 0 5.7 5.7l1.4-1.8 3.4 1.3v3a1.7 1.7 0 0 1-1.8 1.7A14.5 14.5 0 0 1 4.8 6.3 1.7 1.7 0 0 1 6.5 4.5z"
        />
      </svg>
    </span>
    <button
      v-if="showJoinButton"
      type="button"
      class="dc-join-btn"
      :disabled="!!media.busy"
      data-testid="direct-call-bubble-join"
      @click.stop="joinCall"
    >
      加入
    </button>
  </div>
</template>

<style scoped>
.dc-bubble {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 24px;
  color: var(--wao-text);
  font-size: var(--wao-font-body);
  font-weight: 500;
  line-height: 1.4;
  white-space: nowrap;
}

.dc-bubble.is-canceled {
  color: var(--wao-text-2);
}

.dc-live-dot {
  position: relative;
  display: inline-block;
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--wao-dm-live-camera);
  color: var(--wao-dm-live-camera);
}

.dc-live-dot::after {
  content: '';
  position: absolute;
  inset: -3px;
  border: 1.5px solid currentColor;
  border-radius: 50%;
  opacity: 0;
  animation: dcBubblePulse 1.8s ease-out infinite;
}

.dc-label {
  font-variant-numeric: tabular-nums;
}

.dc-icon {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  color: currentColor;
}

.dc-bubble > button.dc-join-btn[type='button'] {
  flex: none;
  min-height: 24px;
  padding: 0 10px;
  margin-left: 2px;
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

.dc-bubble > button.dc-join-btn[type='button']:not(:disabled):hover {
  background: var(--wao-dm-call-join-hover);
  color: var(--wao-dm-call-join-text);
}

.dc-bubble > button.dc-join-btn[type='button']:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}

@keyframes dcBubblePulse {
  0% {
    opacity: 0.7;
    transform: scale(0.7);
  }
  100% {
    opacity: 0;
    transform: scale(1.65);
  }
}

@media (prefers-reduced-motion: reduce) {
  .dc-live-dot::after {
    animation: none;
  }
}
</style>
