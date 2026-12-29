<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useToastHost } from '@/composables/toast'
import { useDailyRitualsStore } from '@/stores/dailyRituals'
import { ritualActionLabel } from '@/utils/dailyRituals'

const rituals = useDailyRitualsStore()
const toastHost = useToastHost()
const route = useRoute()
const router = useRouter()

const DEFAULT_TOP_PX = 12
const TOAST_CLEARANCE_PX = 58
const TOPBAR_GAP_PX = 10

const topOffsetPx = ref(DEFAULT_TOP_PX)
const centerXPx = ref<number | null>(null)
let measureRafId: number | null = null

const hostStyle = computed(() => ({
  '--daily-ritual-top': `${topOffsetPx.value}px`,
  '--daily-ritual-left': centerXPx.value !== null ? `${centerXPx.value}px` : '50%',
}))

const primaryActionLabel = computed(() =>
  rituals.activeRitual ? ritualActionLabel(rituals.activeRitual.target) : '去整理',
)

function measurePlacement() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return
  let nextTop = toastHost.items.length > 0 ? TOAST_CLEARANCE_PX : DEFAULT_TOP_PX
  let nextCenterX: number | null = null

  // 聊天视图存在顶部状态栏（.im-top）时，自动让出顶栏并居中于聊天主内容区，避免遮挡顶栏与跨栏分割线
  const imTop = document.querySelector<HTMLElement>('.im-top')
  if (imTop) {
    const rect = imTop.getBoundingClientRect()
    if (rect.width > 0 && rect.height > 0 && rect.top >= 0 && rect.bottom < window.innerHeight * 0.4) {
      nextTop = Math.max(nextTop, Math.ceil(rect.bottom) + TOPBAR_GAP_PX)
      if (rect.width >= 420) {
        nextCenterX = Math.round(rect.left + rect.width / 2)
      }
    }
  }

  topOffsetPx.value = nextTop
  centerXPx.value = nextCenterX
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

function onGo() {
  void rituals.goActiveTarget(router)
}

function onSnooze() {
  void rituals.snoozeActive()
}

function onSkip() {
  void rituals.skipActive()
}

function onOpenSettings() {
  rituals.dismissCapsuleTemporarily()
  void router.push({ path: '/settings', query: { tab: 'reminders', field: 'daily-rituals' } })
}

watch(
  [() => rituals.activeRitualId, () => toastHost.items.length, () => route.path],
  () => {
    if (rituals.activeRitualId) {
      void nextTick(scheduleMeasure)
    }
  },
  { immediate: true },
)

onMounted(() => {
  measurePlacement()
  window.addEventListener('resize', scheduleMeasure)
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', scheduleMeasure)
  if (measureRafId !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
    window.cancelAnimationFrame(measureRafId)
    measureRafId = null
  }
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="rituals.activeRitual"
      class="daily-ritual-host"
      :style="hostStyle"
      data-testid="daily-ritual-host"
      aria-live="polite"
    >
      <div
        class="daily-ritual-capsule"
        role="status"
        aria-atomic="true"
        :aria-label="rituals.activeRitual.title"
        data-testid="daily-ritual-capsule"
        @mouseenter="rituals.pauseCapsule('pointer', true)"
        @mouseleave="rituals.pauseCapsule('pointer', false)"
        @focusin="rituals.pauseCapsule('focus', true)"
        @focusout="rituals.pauseCapsule('focus', false)"
      >
        <span class="daily-ritual-dot" aria-hidden="true" />
        <span class="daily-ritual-text" data-testid="daily-ritual-message">
          {{ rituals.activeRitual.message }}
        </span>
        <span
          v-if="rituals.activeTodoSummary"
          class="daily-ritual-summary"
          data-testid="daily-ritual-summary"
        >
          {{ rituals.activeTodoSummary }}
        </span>
        <div class="daily-ritual-actions">
          <button
            type="button"
            class="daily-ritual-btn daily-ritual-btn--primary"
            data-testid="daily-ritual-go"
            @mousedown.prevent
            @click="onGo"
          >
            {{ primaryActionLabel }}
          </button>
          <button
            v-if="rituals.activeCanSnooze"
            type="button"
            class="daily-ritual-btn daily-ritual-btn--ghost"
            data-testid="daily-ritual-snooze"
            @mousedown.prevent
            @click="onSnooze"
          >
            稍后
          </button>
          <span class="daily-ritual-countdown" data-testid="daily-ritual-countdown" aria-hidden="true">
            {{ rituals.capsulePaused ? '暂停' : `${rituals.countdownSeconds}s` }}
          </span>
          <button
            type="button"
            class="daily-ritual-icon-btn"
            aria-label="个人每日节奏设置"
            title="个人每日节奏设置"
            data-testid="daily-ritual-settings"
            @mousedown.prevent
            @click="onOpenSettings"
          >
            <i class="ri-settings-3-line" aria-hidden="true" />
          </button>
          <button
            type="button"
            class="daily-ritual-icon-btn"
            aria-label="今日跳过此节奏提醒"
            title="今日跳过"
            data-testid="daily-ritual-skip"
            @mousedown.prevent
            @click="onSkip"
          >
            <span aria-hidden="true">×</span>
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.daily-ritual-host {
  position: fixed;
  top: var(--daily-ritual-top, 12px);
  left: var(--daily-ritual-left, 50%);
  transform: translateX(-50%);
  z-index: var(--wao-z-reminder, 2600);
  max-width: calc(100vw - 24px);
  pointer-events: none;
  transition: top 0.2s ease, left 0.2s ease;
}

.daily-ritual-capsule {
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: var(--wao-space-1);
  min-height: 36px;
  max-width: 100%;
  padding: 5px 8px 5px 12px;
  border-radius: var(--wao-radius-pill);
  border: 1px solid var(--wao-ritual-border);
  background: var(--wao-ritual-bg);
  box-shadow: var(--wao-ritual-shadow);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  color: var(--wao-text);
  font-size: var(--wao-font-help);
  line-height: 1.4;
  white-space: nowrap;
  animation: waoToast 0.22s ease;
}

.daily-ritual-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--wao-ritual-dot);
  flex: none;
}

.daily-ritual-text {
  color: var(--wao-text);
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
}

.daily-ritual-summary {
  flex: none;
  padding: 1px 8px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-ritual-summary-bg);
  color: var(--wao-ritual-summary-text);
  font-size: var(--wao-font-caption);
  font-variant-numeric: tabular-nums;
}

.daily-ritual-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
}

.daily-ritual-btn {
  border: 0;
  border-radius: var(--wao-radius-pill);
  min-height: 24px;
  padding: 2px 10px;
  font-size: var(--wao-font-caption);
  font-weight: 500;
  line-height: 1.4;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.daily-ritual-btn--primary {
  background: var(--wao-primary);
  color: var(--wao-on-primary);
}

.daily-ritual-btn--primary:hover {
  background: var(--wao-primary-hover);
  color: var(--wao-on-primary);
}

.daily-ritual-btn--ghost {
  background: transparent;
  color: var(--wao-text-2);
}

.daily-ritual-btn--ghost:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.daily-ritual-countdown {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-weak);
  font-variant-numeric: tabular-nums;
  padding: 0 2px;
}

.daily-ritual-icon-btn {
  display: inline-grid;
  place-items: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--wao-text-3);
  font-size: var(--wao-font-body);
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.daily-ritual-icon-btn:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.daily-ritual-btn:focus-visible,
.daily-ritual-icon-btn:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
}

@media (prefers-reduced-motion: reduce) {
  .daily-ritual-host,
  .daily-ritual-capsule,
  .daily-ritual-btn,
  .daily-ritual-icon-btn {
    animation: none;
    transition: none;
  }
}
</style>
