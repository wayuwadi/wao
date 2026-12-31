<script setup lang="ts">
import { computed, defineAsyncComponent, inject, nextTick, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import { routeLocationKey } from 'vue-router'
import { fetchOrcaNodes } from '@/api/orcaRelay'
import { useTheme } from '@/composables/theme'
import { useWaoTimeGlobal } from '@/composables/waoTimeGlobal'
import { clockTime } from '@/utils/time'
import type { OrcaNeedsYouSnapshot } from '@/utils/desktopHost'
import {
  clearRegiaSnapshotCache,
  hasAnyDesktopOrcaBridge,
  hasDesktopRegiaBridge,
  hydrateRegiaSnapshotCache,
  isRegiaSnapshotStale,
  refreshRegiaSnapshot,
  REGIA_PREWARM_STALE_MS,
  resolveRegiaBadgeTone,
  resolveRegiaSourceMode,
  useRegiaPanoramaSignal,
  type RegiaBadgeTone,
  type RegiaSummaryDto,
} from '@/utils/regiaDeck'
import WaoLogo from '@/components/WaoLogo.vue'
import WeatherPanel from '@/components/calendar/WeatherPanel.vue'
import HomeOverviewCard from '@/components/home/HomeOverviewCard.vue'
import HomeWaoTimeStage from '@/components/home/HomeWaoTimeStage.vue'
import HomeWaoTimeSettings from '@/components/home/HomeWaoTimeSettings.vue'
import HomeTwinStage from '@/components/home/HomeTwinStage.vue'
import { dailyQuoteSeed, pickHomeQuote, randomHomeQuoteIndex } from '@/components/home/homeQuotes'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { useWeatherStore } from '@/stores/weather'
import { usePreferenceStore } from '@/stores/preferences'
import { livingWeather } from '@/components/home/livingWeather'

const HomeRegiaDeck = defineAsyncComponent(() => import('@/components/home/HomeRegiaDeck.vue'))

const data = useDataStore()
const session = useSessionStore()
const weather = useWeatherStore()
const preferences = usePreferenceStore()
const route = inject(routeLocationKey, null)
const { effective } = useTheme()

const regiaOpen = ref(false)
const regiaBadgeTone = ref<RegiaBadgeTone>('idle')
const hasDesktopBridge = ref(hasAnyDesktopOrcaBridge())
const hasRemoteRelay = ref(false)
const panoramaSignal = useRegiaPanoramaSignal()
let relayProbeVersion = 0
let homeDisposed = false
let homeWindowBlurred = false
let prewarmIdleId: number | null = null
let prewarmTimerId: ReturnType<typeof setTimeout> | null = null

const regiaAvailable = computed(() => hasDesktopBridge.value || hasRemoteRelay.value)
const regiaRootLabel = computed(() => session.currentUser?.name?.trim() || '我（决策节点）')

function isHomePageActive(): boolean {
  return !homeDisposed && !homeWindowBlurred && (typeof document === 'undefined' || !document.hidden)
}

function cancelRegiaPrewarm() {
  if (prewarmIdleId !== null && typeof window !== 'undefined' && typeof window.cancelIdleCallback === 'function') {
    window.cancelIdleCallback(prewarmIdleId)
  }
  prewarmIdleId = null
  if (prewarmTimerId !== null) {
    clearTimeout(prewarmTimerId)
    prewarmTimerId = null
  }
}

function runRegiaPrewarmIfNeeded() {
  if (!isHomePageActive() || regiaOpen.value) return
  if (!hasDesktopRegiaBridge()) return
  if (!isRegiaSnapshotStale(REGIA_PREWARM_STALE_MS, 'desktop')) return
  void refreshRegiaSnapshot({ force: false, mode: 'desktop' })
}

function scheduleRegiaPrewarm() {
  if (!isHomePageActive() || regiaOpen.value) return
  if (!hasDesktopRegiaBridge()) return
  if (!isRegiaSnapshotStale(REGIA_PREWARM_STALE_MS, 'desktop')) return
  if (prewarmIdleId !== null || prewarmTimerId !== null) return
  if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
    prewarmIdleId = window.requestIdleCallback(
      () => {
        prewarmIdleId = null
        runRegiaPrewarmIfNeeded()
      },
      { timeout: 2_500 },
    )
    return
  }
  prewarmTimerId = setTimeout(() => {
    prewarmTimerId = null
    runRegiaPrewarmIfNeeded()
  }, 600)
}

function onHomeVisibilityChange() {
  if (typeof document !== 'undefined' && document.hidden) {
    cancelRegiaPrewarm()
  } else if (isHomePageActive()) {
    scheduleRegiaPrewarm()
  }
}

function onHomeWindowBlur() {
  homeWindowBlurred = true
  cancelRegiaPrewarm()
}

function onHomeWindowFocus() {
  homeWindowBlurred = false
  if (isHomePageActive()) {
    scheduleRegiaPrewarm()
  }
}

function toggleRegiaDeck() {
  regiaOpen.value = !regiaOpen.value
}

function closeRegiaDeck() {
  regiaOpen.value = false
}

function onRegiaSummaryChange(nextSummary: RegiaSummaryDto, running: boolean) {
  regiaBadgeTone.value = resolveRegiaBadgeTone(nextSummary, running)
}

function onPassiveOrcaUpdate(event: Event) {
  hasDesktopBridge.value = hasAnyDesktopOrcaBridge()
  const detail = (event as CustomEvent<Partial<OrcaNeedsYouSnapshot> | undefined>).detail
  if (!detail || typeof detail !== 'object') return
  regiaBadgeTone.value = resolveRegiaBadgeTone(
    {
      needsYou: detail.needsYouCount ?? 0,
      workingBots: detail.workingCount ?? 0,
    },
    Boolean(detail.running),
  )
  scheduleRegiaPrewarm()
}

async function probeRemoteRelayOnce() {
  hasDesktopBridge.value = hasAnyDesktopOrcaBridge()
  if (hasDesktopBridge.value || !session.readOwner) {
    hasRemoteRelay.value = false
    return
  }
  const gen = ++relayProbeVersion
  try {
    const resp = await fetchOrcaNodes()
    if (gen !== relayProbeVersion) return
    hasRemoteRelay.value = Array.isArray(resp?.nodes) && resp.nodes.length > 0
  } catch {
    if (gen !== relayProbeVersion) return
    hasRemoteRelay.value = false
  }
}

watch(
  () => session.readOwner,
  (nextOwner, prevOwner) => {
    relayProbeVersion++
    if (prevOwner && nextOwner !== prevOwner) {
      clearRegiaSnapshotCache()
    }
    regiaOpen.value = false
    regiaBadgeTone.value = 'idle'
    hasRemoteRelay.value = false
    void probeRemoteRelayOnce()
  },
  { immediate: true },
)

watch(panoramaSignal, (val) => {
  if (val > 0) {
    hasDesktopBridge.value = hasAnyDesktopOrcaBridge()
    regiaOpen.value = true
  }
})

if (route) {
  watch(
    () => route.query?.regia,
    (flag) => {
      if (flag === '1') {
        hasDesktopBridge.value = hasAnyDesktopOrcaBridge()
        regiaOpen.value = true
      }
    },
    { immediate: true },
  )
  watch(
    () => route.path,
    (nextPath, prevPath) => {
      if (prevPath && nextPath !== prevPath && regiaOpen.value) {
        regiaOpen.value = false
      }
    },
  )
}

const living = computed(() =>
  livingWeather(
    weather.days.find((day) => day.date === data.today),
    weather.loaded &&
      !!weather.prefs.location &&
      !weather.forecasting &&
      !weather.forecastError &&
      !weather.stale,
  ),
)

const waoTimeStage = ref<InstanceType<typeof HomeWaoTimeStage>>()
const dayAside = ref<HTMLElement>()
const asideFadeLeft = ref(false)
const asideFadeRight = ref(false)
const waoTimeDialogOpen = ref(false)
const waoTime = useWaoTimeGlobal()
const now = waoTime.now
const manualPreview = computed(() =>
  waoTime.manualOverride.value?.mode === 'force-on'
    ? 'on'
    : waoTime.manualOverride.value?.mode === 'force-off'
      ? 'off'
      : null,
)
const waoTimeActive = waoTime.homeActive
const waoTimeRangeLabel = waoTime.rangeLabel

const hoursMinutes = computed(() => clockTime(now.value))

const quoteIndex = ref(dailyQuoteSeed(data.today))
watch(
  () => data.today,
  (today) => {
    quoteIndex.value = dailyQuoteSeed(today)
  },
)

const isCustomCopy = computed(
  () => preferences.homeWaoTime.copyMode === 'custom' && !!preferences.homeWaoTime.customCopy.trim(),
)
const homeQuoteText = computed(() =>
  isCustomCopy.value
    ? preferences.homeWaoTime.customCopy.trim()
    : pickHomeQuote(waoTimeActive.value, quoteIndex.value),
)

function shuffleQuote() {
  quoteIndex.value = randomHomeQuoteIndex(waoTimeActive.value, quoteIndex.value)
}

function shuffleQuoteIfRandom() {
  if (!isCustomCopy.value) shuffleQuote()
}

function toggleWaoTimePreview() {
  waoTime.togglePreview()
  waoTimeDialogOpen.value = false
}

/** 仅预览中显示「退出预览」；日间非时段的 force-off 覆盖不再误显；时段内暂回日间才提供「恢复自动」。 */
const previewControlLabel = computed(() => {
  if (manualPreview.value === 'on') return '退出预览'
  if (manualPreview.value === 'off' && waoTime.scheduledActive.value) return '恢复自动'
  return ''
})

function clearManualPreview() {
  waoTime.clearOverride()
}

function tap(event: MouseEvent) {
  if (
    waoTimeActive.value &&
    !(event.target instanceof Element && event.target.closest('button, a, input, select'))
  ) {
    waoTimeStage.value?.burst(event.clientX, event.clientY)
  }
}

function move(event: PointerEvent) {
  if (waoTimeActive.value) waoTimeStage.value?.moveCursor(event.clientX, event.clientY)
}

function leaveStage() {
  waoTimeStage.value?.leaveCursor()
}

function syncAsideFade() {
  const el = dayAside.value
  if (!el) return
  const overflow = el.scrollWidth - el.clientWidth
  asideFadeLeft.value = overflow > 2 && el.scrollLeft > 2
  asideFadeRight.value = overflow > 2 && el.scrollLeft < overflow - 2
}

let asideResizeObserver: ResizeObserver | null = null
watch([previewControlLabel, () => weather.loaded, () => weather.prefs.location], () => {
  void nextTick(syncAsideFade)
})
onMounted(() => {
  homeDisposed = false
  homeWindowBlurred = false
  hasDesktopBridge.value = hasAnyDesktopOrcaBridge()
  hydrateRegiaSnapshotCache(resolveRegiaSourceMode())
  window.addEventListener('resize', syncAsideFade)
  window.addEventListener('wao-orca-needs-you-updated', onPassiveOrcaUpdate)
  window.addEventListener('wao-orca-updated', onPassiveOrcaUpdate)
  window.addEventListener('blur', onHomeWindowBlur)
  window.addEventListener('focus', onHomeWindowFocus)
  document.addEventListener('visibilitychange', onHomeVisibilityChange)
  if (typeof ResizeObserver !== 'undefined' && dayAside.value) {
    asideResizeObserver = new ResizeObserver(syncAsideFade)
    asideResizeObserver.observe(dayAside.value)
  }
  void nextTick(syncAsideFade)
  scheduleRegiaPrewarm()
})
onDeactivated(() => {
  cancelRegiaPrewarm()
  regiaOpen.value = false
})
onBeforeUnmount(() => {
  homeDisposed = true
  relayProbeVersion++
  cancelRegiaPrewarm()
  regiaOpen.value = false
  asideResizeObserver?.disconnect()
  asideResizeObserver = null
  window.removeEventListener('resize', syncAsideFade)
  window.removeEventListener('wao-orca-needs-you-updated', onPassiveOrcaUpdate)
  window.removeEventListener('wao-orca-updated', onPassiveOrcaUpdate)
  window.removeEventListener('blur', onHomeWindowBlur)
  window.removeEventListener('focus', onHomeWindowFocus)
  document.removeEventListener('visibilitychange', onHomeVisibilityChange)
})
</script>

<template>
  <main
    class="home wao-page-frame"
    :class="{ 'is-regia-open': regiaOpen }"
    @click="tap"
    @pointermove="move"
    @pointerleave="leaveStage"
  >
    <section
      class="home-rest-welcome"
      :class="{ 'is-wao-time': waoTimeActive, 'is-regia-open': regiaOpen }"
    >
      <HomeWaoTimeStage
        ref="waoTimeStage"
        :active="waoTimeActive"
        :dark-surface="effective === 'dark'"
        :sky="living.sky"
      />
      <header class="home-day" data-tauri-drag-region>
        <HomeOverviewCard
          :regia-available="regiaAvailable"
          :regia-open="regiaOpen"
          :regia-tone="regiaBadgeTone"
          @toggle-regia="toggleRegiaDeck"
        />
        <div
          ref="dayAside"
          class="home-day-aside"
          :class="{ 'fade-left': asideFadeLeft, 'fade-right': asideFadeRight }"
          @scroll.passive="syncAsideFade"
        >
          <div class="home-weather-glance" title="今日天气预报，非实时天气">
            <WeatherPanel surface="calendar" :date="data.today" toolbar glance />
          </div>
          <div class="wao-time-controls">
            <button
              type="button"
              class="wao-time-trigger"
              :class="{ active: waoTimeActive }"
              :aria-label="`设置 娃与娃Time（当前 ${waoTimeRangeLabel}）`"
              :title="`娃与娃Time：${preferences.homeWaoTime.enabled ? waoTimeRangeLabel : '已关闭'}`"
              @click.stop="waoTimeDialogOpen = true"
            >
              <span class="wao-time-dot" aria-hidden="true" />
              <span>娃与娃Time</span>
            </button>
            <button
              v-if="previewControlLabel"
              type="button"
              class="wao-time-exit-preview"
              @click.stop="clearManualPreview"
            >
              {{ previewControlLabel }}
            </button>
          </div>
        </div>
      </header>

      <div v-if="regiaOpen" class="home-regia-slot">
        <HomeRegiaDeck
          :root-label="regiaRootLabel"
          @close="closeRegiaDeck"
          @summary-change="onRegiaSummaryChange"
        />
      </div>

      <div v-if="!regiaOpen" class="home-rest-copy">
        <p class="home-brand-signature" :class="{ 'wao-time-signature': waoTimeActive }">
          <WaoLogo wordmark />
          <span>· {{ waoTimeActive ? '娃与娃Time' : '一呼一吸' }}</span>
        </p>
        <time class="home-clock wao-tabular" aria-live="off">{{ hoursMinutes }}</time>
        <div class="home-quote-row">
          <p class="home-quote">{{ homeQuoteText }}</p>
          <div class="home-quote-actions">
            <button
              v-if="!isCustomCopy"
              type="button"
              class="quote-action-btn"
              aria-label="换一句寄语"
              title="换一句"
              @click.stop="shuffleQuote"
            >
              <i class="ri-refresh-line" aria-hidden="true" />
            </button>
            <button
              type="button"
              class="quote-action-btn"
              aria-label="自定义首页寄语"
              title="自定义寄语"
              @click.stop="waoTimeDialogOpen = true"
            >
              <i class="ri-edit-line" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>

      <div v-if="!regiaOpen" class="home-companion-space">
        <HomeTwinStage
          :dark-visual="waoTimeActive || effective === 'dark'"
          :wao-time="waoTimeActive"
          @interact="shuffleQuoteIfRandom"
        />
      </div>
    </section>

    <HomeWaoTimeSettings
      :open="waoTimeDialogOpen"
      :previewing="manualPreview === 'on'"
      @close="waoTimeDialogOpen = false"
      @toggle-preview="toggleWaoTimePreview"
    />
  </main>
</template>

<style scoped>
.home {
  height: 100%;
  min-height: 100%;
  min-width: 0;
  display: flex;
}
.home.is-regia-open {
  height: auto;
  min-height: 100%;
}
:global(.tab-page-window:not(.floating):has(> .window-content > .home.is-regia-open)),
:global(.window-content:has(> .home.is-regia-open)) {
  height: auto;
  min-height: 100%;
}
.home-rest-welcome {
  position: relative;
  flex: 1;
  min-width: 0;
  min-height: 100%;
  padding: var(--wao-space-3) clamp(24px, 3.6vw, 48px) 0;
  background: var(--wao-home-day-bg);
  display: grid;
  grid-template-columns: minmax(360px, 500px) minmax(0, 1fr);
  grid-template-rows: auto minmax(340px, 1fr);
  gap: var(--wao-space-3);
  overflow: hidden;
  transition: background-color 0.35s ease;
}
.home-rest-welcome.is-regia-open {
  height: auto;
  min-height: 100%;
  grid-template-rows: auto minmax(0, 1fr);
  align-content: start;
  gap: var(--wao-space-2);
  overflow-x: clip;
  overflow-y: visible;
  padding-bottom: var(--wao-space-3);
}
.home-regia-slot {
  grid-column: 1 / -1;
  position: relative;
  z-index: 3;
  min-width: 0;
}
.home-rest-welcome.is-wao-time .home-regia-slot {
  --wao-bg-sub: var(--wao-time-surface);
  --wao-bg-card: var(--wao-time-bg);
}
.home-day {
  grid-column: 1 / -1;
  position: relative;
  z-index: 4;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--wao-space-1) var(--wao-space-2);
}
.home-day-aside {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--wao-space-1);
}
.wao-time-controls {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.wao-time-trigger,
.wao-time-exit-preview {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: var(--wao-home-pill-height);
  padding: 5px 12px;
  border: 1px solid var(--wao-home-pill-border);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-home-pill-bg);
  box-shadow: var(--wao-home-pill-shadow);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.2s ease, border-color 0.2s ease, box-shadow 0.2s ease, color 0.2s ease;
}
.wao-time-trigger:hover,
.wao-time-exit-preview:hover {
  background: var(--wao-home-pill-hover);
  border-color: var(--wao-line-strong);
  color: var(--wao-text);
}
.wao-time-trigger:focus-visible,
.wao-time-exit-preview:focus-visible,
.quote-action-btn:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}
.wao-time-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--wao-text-weak);
  flex-shrink: 0;
}
.wao-time-trigger.active {
  border-color: var(--wao-time-border-strong);
  background: var(--wao-time-surface);
  color: var(--wao-time-accent-bright);
  box-shadow: var(--wao-time-pill-glow);
}
.wao-time-trigger.active .wao-time-dot {
  background: var(--wao-time-mint);
  box-shadow: var(--wao-time-glow);
}
.home-rest-copy {
  position: relative;
  z-index: 2;
  align-self: center;
  min-width: 0;
  padding-bottom: var(--wao-space-4);
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-1);
}
.home-brand-signature {
  margin: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  white-space: nowrap;
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
}
.home-brand-signature :deep(.wao-logo) {
  gap: 7px;
  color: var(--wao-primary-text);
}
.home-brand-signature :deep(.wao-logo-symbol) {
  width: 24px;
  height: 24px;
}
.home-brand-signature :deep(.wao-logo-name) {
  font-size: var(--wao-font-card-title);
  font-weight: var(--wao-weight-heading);
  letter-spacing: 0.08em;
}
.home-clock {
  display: block;
  margin: 4px 0 2px;
  font-size: var(--wao-home-clock-size);
  font-weight: var(--wao-weight-heading);
  line-height: 1.08;
  letter-spacing: -0.02em;
  color: var(--wao-text);
}
.home-quote-row {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  max-width: 460px;
}
.home-quote {
  margin: 0;
  color: var(--wao-text-2);
  font-size: var(--wao-home-quote-size);
  line-height: 1.75;
  text-wrap: pretty;
}
.home-quote-actions {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
  opacity: 0;
  transition: opacity 0.2s ease;
}
.home-quote-row:hover .home-quote-actions,
.home-quote-row:focus-within .home-quote-actions {
  opacity: 1;
}
.quote-action-btn {
  width: 28px;
  height: 28px;
  display: inline-grid;
  place-items: center;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--wao-text-3);
  font-size: var(--wao-font-body);
  cursor: pointer;
  transition: background-color 0.2s ease, color 0.2s ease;
}
.quote-action-btn:hover {
  background: var(--wao-home-pill-bg);
  color: var(--wao-primary-text);
}
.home-companion-space {
  position: relative;
  z-index: 2;
  min-width: 0;
  min-height: 340px;
  display: flex;
  align-items: flex-end;
  justify-content: center;
}
.home-rest-welcome.is-wao-time {
  background: var(--wao-time-bg);
  --wao-bg-card: var(--wao-time-surface);
  --wao-bg-sub: var(--wao-time-surface-sub);
  --wao-bg-hover: var(--wao-time-surface-hover);
  --wao-text: var(--wao-time-text);
  --wao-text-2: var(--wao-time-text-2);
  --wao-text-3: var(--wao-time-text-3);
  --wao-text-weak: var(--wao-time-text-3);
  --wao-line: var(--wao-time-border);
  --wao-line-control: var(--wao-time-border);
  --wao-line-strong: var(--wao-time-border-strong);
  --wao-primary-soft: var(--wao-time-accent-soft);
  --wao-primary-text: var(--wao-time-accent-bright);
  --wao-primary-line: var(--wao-time-border-strong);
  --wao-home-pill-bg: var(--wao-time-surface);
  --wao-home-pill-hover: var(--wao-time-surface-hover);
  --wao-home-pill-border: var(--wao-time-border);
  --wao-home-pill-divider: var(--wao-time-pill-divider);
  --wao-home-pill-shadow: none;
  --wao-home-alert-dot: var(--wao-time-amber);
  --wao-home-muted-dot: var(--wao-time-text-3);
  --wao-home-rain-color: var(--wao-time-dial-ring);
}
.home-rest-welcome.is-wao-time .home-day :deep(.overview-details) {
  background-color: var(--wao-time-bg);
}
.home-rest-welcome.is-wao-time .wao-time-signature > span {
  color: var(--wao-time-accent-bright);
}
@media (hover: none) {
  .home-quote-actions {
    opacity: 1;
  }
}
@media (max-width: 960px) {
  .home-rest-welcome {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: auto auto minmax(260px, 1fr);
    padding: var(--wao-space-2) var(--wao-space-2) 0;
    gap: var(--wao-space-2);
  }
  .home-rest-welcome.is-regia-open {
    grid-template-rows: auto minmax(0, 1fr);
    padding-bottom: var(--wao-space-2);
  }
  .home-rest-copy {
    padding-bottom: 0;
  }
  .home-companion-space {
    min-height: 260px;
  }
}
@media (max-width: 760px) {
  /* 手机顶栏：额度/卦象胶囊与天气/娃与娃Time 各收为一条可横向滑动的紧凑行，首屏不再被 3-4 行胶囊占满。 */
  .home-day {
    flex-direction: column;
    align-items: stretch;
    flex-wrap: nowrap;
    gap: var(--wao-space-1);
  }
  .home-day-aside {
    flex-wrap: nowrap;
    overflow-x: auto;
    overscroll-behavior-x: contain;
    scrollbar-width: none;
    margin-inline: calc(var(--wao-space-2) * -1);
    padding-inline: var(--wao-space-2);
  }
  .home-day-aside.fade-right {
    -webkit-mask-image: linear-gradient(to right, var(--wao-text) calc(100% - 32px), transparent 100%);
    mask-image: linear-gradient(to right, var(--wao-text) calc(100% - 32px), transparent 100%);
  }
  .home-day-aside.fade-left {
    -webkit-mask-image: linear-gradient(to right, transparent 0, var(--wao-text) 24px, var(--wao-text) 100%);
    mask-image: linear-gradient(to right, transparent 0, var(--wao-text) 24px, var(--wao-text) 100%);
  }
  .home-day-aside.fade-left.fade-right {
    -webkit-mask-image: linear-gradient(to right, transparent 0, var(--wao-text) 24px, var(--wao-text) calc(100% - 32px), transparent 100%);
    mask-image: linear-gradient(to right, transparent 0, var(--wao-text) 24px, var(--wao-text) calc(100% - 32px), transparent 100%);
  }
  .home-day-aside::-webkit-scrollbar {
    display: none;
  }
  .home-day-aside > *,
  .home-weather-glance {
    flex: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  .home-rest-welcome,
  .home-quote-actions,
  .wao-time-trigger,
  .wao-time-exit-preview {
    transition: none;
  }
}
</style>
