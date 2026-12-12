<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { isNavigationFailure, NavigationFailureType, useRouter } from 'vue-router'
import { homeJourneyExperience } from '@/composables/homeJourneyExperience'
import WaoLogo from '@/components/WaoLogo.vue'
import { completeRestJourney, requestRestJourney, restJourneyRequested } from '@/composables/restJourney'
import { requestWritingFocus, requestWritingJourney, writingJourneyRequested } from '@/composables/writingJourney'
import WeatherPanel from '@/components/calendar/WeatherPanel.vue'
import HomeOverviewCard from '@/components/home/HomeOverviewCard.vue'
import HomeCompanions from '@/components/home/HomeCompanions.vue'
import HomeSurprises from '@/components/home/HomeSurprises.vue'
import HomeHiddenWorld from '@/components/home/HomeHiddenWorld.vue'
import HomePointerPlay from '@/components/home/HomePointerPlay.vue'
import HomeWaoTimeStage from '@/components/home/HomeWaoTimeStage.vue'
import HomeWaoTimeSettings from '@/components/home/HomeWaoTimeSettings.vue'
import { formatWaoTimeRange, isWaoTimeActive } from '@/components/home/waoTime'
import { createWorldChoices } from '@/components/home/companionWorld'
import type { SurpriseStyle } from '@/components/home/companionSurprises'
import { useDataStore } from '@/stores/data'
import { useWeatherStore } from '@/stores/weather'
import { useSessionStore } from '@/stores/session'
import { usePreferenceStore } from '@/stores/preferences'
import { livingWeather } from '@/components/home/livingWeather'
const data = useDataStore()
const weather = useWeatherStore()
const session = useSessionStore()
const preferences = usePreferenceStore()
const living = computed(() => livingWeather(weather.days.find(day => day.date === data.today), weather.loaded && !!weather.prefs.location && !weather.forecasting && !weather.forecastError && !weather.stale))
const companions = ref<InstanceType<typeof HomeCompanions>>()
const surprises = ref<InstanceType<typeof HomeSurprises>>()
const world = ref<InstanceType<typeof HomeHiddenWorld>>()
const pointerPlay = ref<InstanceType<typeof HomePointerPlay>>()
const waoTimeStage = ref<InstanceType<typeof HomeWaoTimeStage>>()
const waoTimeDialogOpen = ref(false)
const manualPreview = ref<'on' | 'off' | null>(null)
const now = ref(new Date())
const scheduledWaoTime = computed(() => isWaoTimeActive(preferences.homeWaoTime, now.value))
const waoTimeActive = computed(() =>
  manualPreview.value === 'on' ? true : manualPreview.value === 'off' ? false : scheduledWaoTime.value,
)
const waoTimeRangeLabel = computed(() => formatWaoTimeRange(preferences.homeWaoTime))
const waoClockText = computed(() => {
  const current = now.value
  return [current.getHours(), current.getMinutes(), current.getSeconds()]
    .map((part) => String(part).padStart(2, '0'))
    .join(':')
})
let clockTimer: ReturnType<typeof setTimeout> | undefined
function scheduleClockTick() {
  clearTimeout(clockTimer)
  const delay = waoTimeActive.value ? 1000 : 15000
  clockTimer = setTimeout(() => {
    now.value = new Date()
    scheduleClockTick()
  }, delay)
}
function syncClockNow() {
  now.value = new Date()
  scheduleClockTick()
}
function toggleWaoTimePreview() {
  manualPreview.value = waoTimeActive.value ? 'off' : 'on'
  waoTimeDialogOpen.value = false
}
function clearManualPreview() {
  manualPreview.value = null
}
watch(waoTimeActive, () => scheduleClockTick())
watch(() => [preferences.homeWaoTime.enabled, preferences.homeWaoTime.startMinute, preferences.homeWaoTime.endMinute], () => {
  manualPreview.value = null
  now.value = new Date()
})
onMounted(() => {
  syncClockNow()
  window.addEventListener('focus', syncClockNow)
  document.addEventListener('visibilitychange', syncClockNow)
})
onBeforeUnmount(() => {
  clearTimeout(clockTimer)
  window.removeEventListener('focus', syncClockNow)
  document.removeEventListener('visibilitychange', syncClockNow)
})
const choices = createWorldChoices()
const anchors = () => companions.value?.anchors() ?? []
function surprise(style: SurpriseStyle) { surprises.value?.celebrate(style); world.value?.celebrated() }
function clearSurprises() { surprises.value?.clear(); world.value?.clear(); pointerPlay.value?.clear() }
function tap(event: MouseEvent) {
  if (waoTimeActive.value && !(event.target instanceof Element && event.target.closest('button, a, input, select'))) {
    waoTimeStage.value?.burst(event.clientX, event.clientY)
  }
  if (pointerPlay.value?.consumeTap(event)) return
  surprises.value?.tap(event); world.value?.tap(event)
}
function beginRandom() { companions.value?.settle(); surprises.value?.clear(); world.value?.clear() }
function down(event: PointerEvent) { pointerPlay.value?.down(event); world.value?.down(event) }
function move(event: PointerEvent) {
  if (waoTimeActive.value) waoTimeStage.value?.moveCursor(event.clientX, event.clientY)
  pointerPlay.value?.move(event); surprises.value?.sweep(event); world.value?.move(event)
}
function up(event: PointerEvent) { pointerPlay.value?.up(event); world.value?.up(event) }
function leaveStage() {
  pointerPlay.value?.release()
  waoTimeStage.value?.leaveCursor()
}
function actions(event: MouseEvent | KeyboardEvent, index?: number) {
  pointerPlay.value?.trigger(event, index)
}
const router = useRouter()
const entering = ref(false)
const entryError = ref('')
async function enterRoutine(kind: 'rest' | 'writing') {
  entering.value = true
  try {
    const path = kind === 'rest' ? '/breathe' : '/notes'
    const failure = await router.push(path)
    // 工作区页签注入的 currentRoute 是首页快照，成功导航以 push 的结果为准。
    if (isNavigationFailure(failure) && !isNavigationFailure(failure, NavigationFailureType.duplicated)) throw new Error('navigation')
    await nextTick()
    if (kind === 'rest') completeRestJourney(false, true)
    else requestWritingFocus()
  } catch { entryError.value = kind === 'rest' ? '休息页面暂时未能打开，请再试一次。' : '小记暂时未能打开，请再试一次。已有草稿仍保留。' }
  finally { entering.value = false }
}
function begin(kind: 'rest' | 'writing', replay = false) {
  if (entering.value || restJourneyRequested.value || writingJourneyRequested.value) return
  entryError.value = ''
  clearSurprises(); companions.value?.settle()
  if (homeJourneyExperience.value[kind] && !replay) { void enterRoutine(kind); return }
  if (kind === 'rest') requestRestJourney()
  else requestWritingJourney()
}
function rest(replay = false) { begin('rest', replay) }
function write(replay = false) { begin('writing', replay) }
</script>

<template>
  <main class="home wao-page-frame" @contextmenu="actions" @click="tap" @pointerdown="down" @pointermove="move" @pointerup="up" @pointerleave="leaveStage" @pointercancel="clearSurprises">
    <section class="home-rest-welcome" :class="{ 'is-wao-time': waoTimeActive }">
      <HomeWaoTimeStage ref="waoTimeStage" :active="waoTimeActive" :now="now" />
      <header class="home-day">
        <HomeOverviewCard />
        <div class="home-day-aside">
          <div class="home-weather-glance" title="今日天气预报，非实时天气"><WeatherPanel surface="calendar" :date="data.today" toolbar glance /></div>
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
              <small v-if="preferences.homeWaoTime.enabled">{{ waoTimeRangeLabel }}</small>
            </button>
            <button
              v-if="manualPreview !== null"
              type="button"
              class="wao-time-exit-preview"
              @click.stop="clearManualPreview"
            >
              退出预览
            </button>
          </div>
        </div>
      </header>
      <div class="home-rest-copy">
        <p v-if="waoTimeActive" class="home-brand-signature wao-time-signature">
          <span class="wao-time-badge-dot" aria-hidden="true" />
          <WaoLogo wordmark />
          <span>· 娃与娃TIME · {{ waoTimeRangeLabel }}</span>
        </p>
        <p v-else class="home-brand-signature"><WaoLogo wordmark /><span>· 一呼一吸</span></p>
        <h1>{{ waoTimeActive ? '娃与娃Time' : '留一点空白，再开始。' }}</h1>
        <p v-if="waoTimeActive" class="wao-time-clock wao-tabular" aria-live="off">{{ waoClockText }}</p>
        <p>{{ waoTimeActive ? '夜幕已至，把节奏放慢，留给属于娃与娃的专注与陪伴。' : '随时暂停手边的事，回到呼吸与静坐的空间。' }}</p>
        <div class="home-actions">
          <div class="entry-action">
            <button class="rest-entrance" :disabled="entering || restJourneyRequested || !!writingJourneyRequested" @click.stop="rest()">休息一下 <span aria-hidden="true">↗</span></button>
            <button v-if="homeJourneyExperience.rest" class="journey-replay" aria-label="重看休息旅程" title="重看休息旅程" :disabled="entering || restJourneyRequested || !!writingJourneyRequested" @click.stop="rest(true)"><i class="ri-refresh-line" aria-hidden="true"></i></button>
          </div>
          <div class="entry-action">
            <button class="rest-entrance writing-entrance" :disabled="entering || restJourneyRequested || !!writingJourneyRequested" @click.stop="write()">写点东西 <i class="ri-quill-pen-line" aria-hidden="true"></i></button>
            <button v-if="homeJourneyExperience.writing" class="journey-replay" aria-label="重看写作旅程" title="重看写作旅程" :disabled="entering || restJourneyRequested || !!writingJourneyRequested" @click.stop="write(true)"><i class="ri-refresh-line" aria-hidden="true"></i></button>
          </div>
        </div>
        <p v-if="entryError" class="entry-error" role="alert">{{ entryError }}</p>
        <small class="play-hint">点一下伙伴，让它变成泡泡。按住留白或右键，随机遇见一点惊喜。</small>
      </div>
      <div class="home-companion-space"><HomeCompanions ref="companions" :choices="choices" :weather="living" :member="session.currentUser.id" :date="data.today" :blocked="restJourneyRequested || !!writingJourneyRequested" @random="actions" @surprise="surprise" @cancel-surprises="clearSurprises" @world="world?.story($event)" /></div>
    </section>
    <HomeSurprises ref="surprises" />
    <HomeHiddenWorld ref="world" :anchors="anchors" :choices="choices" @story="companions?.story($event)" />
    <HomePointerPlay ref="pointerPlay" :anchors="anchors" :available="() => !!companions?.ready" @begin="beginRandom" @activity="companions?.perform($event)" @story="companions?.story($event)" />
    <HomeWaoTimeSettings
      :open="waoTimeDialogOpen"
      :previewing="manualPreview === 'on'"
      @close="waoTimeDialogOpen = false"
      @toggle-preview="toggleWaoTimePreview"
    />

  </main>
</template>

<style scoped>
.entry-action { display:flex; align-items:center; gap:2px; }
.journey-replay { width:32px; height:36px; display:grid; place-items:center; border:0; border-radius:50%; background:transparent; color:var(--wao-text-3); cursor:pointer; font-size:16px; }
.journey-replay:hover { color:var(--wao-primary-text); background:var(--wao-primary-soft); }
.journey-replay:focus-visible { outline:2px solid var(--wao-primary-text); outline-offset:2px; }
.journey-replay:disabled { opacity:.5; cursor:default; }
.home-rest-copy .entry-error { color:var(--wao-danger); }

.home { height: 100%; min-width: 0; display: flex; }
/* Keep the header's popovers above the copy and animated companions. */
.home-day { position: relative; z-index: 2; display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px; }
.home-day-aside { display: flex; align-items: center; flex-wrap: wrap; gap: var(--wao-space-1); }
.wao-time-controls { display: inline-flex; align-items: center; gap: 6px; }
.wao-time-trigger {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 30px;
  padding: 4px 10px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  cursor: pointer;
  transition: background-color 0.2s ease, border-color 0.2s ease, box-shadow 0.2s ease, color 0.2s ease;
}
.wao-time-trigger:hover {
  background: var(--wao-bg-hover);
  border-color: var(--wao-line-strong);
  color: var(--wao-text);
}
.wao-time-trigger small {
  color: var(--wao-text-3);
  font-family: var(--wao-font-mono);
  font-size: var(--wao-font-caption);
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
.wao-time-trigger.active small {
  color: var(--wao-time-text-2);
}
.wao-time-trigger.active .wao-time-dot {
  background: var(--wao-time-mint);
  box-shadow: var(--wao-time-glow);
}
.wao-time-exit-preview {
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  padding: 4px 10px;
  min-height: 30px;
  font-size: var(--wao-font-caption);
  cursor: pointer;
}
.wao-time-exit-preview:hover {
  background: var(--wao-bg-hover);
}
.home-rest-welcome { position: relative; flex: 1; min-width: 0; padding: 24px 28px 0; border: 1px solid var(--wao-line); border-radius: 16px; background: var(--wao-bg-card); display: grid; grid-template-columns: minmax(300px, 320px) minmax(0, 1fr); grid-template-rows: auto minmax(350px, 1fr); gap: 24px; overflow: hidden; transition: background-color 0.35s ease, border-color 0.35s ease; }
.home-day { grid-column: 1 / -1; }
.home-rest-copy { position: relative; z-index: 1; align-self: center; min-width: 0; max-width: 380px; padding-bottom: 28px; }
.home-companion-space { position: relative; z-index: 1; min-width: 0; min-height: 350px; height: calc(100% + 32px); margin: 0 -28px -32px -48px; transform: translateY(-32px); }
.home-rest-copy p { color: var(--wao-text-weak); font-size: 13px; line-height: 1.8; }
.home-rest-copy > p:not(.home-brand-signature) { color: var(--wao-text-2); }
.home-rest-copy .home-brand-signature { display: flex; align-items: center; gap: 9px; }
.home-brand-signature > span { color: var(--wao-text-3); font-size: 13px; }
.home-brand-signature :deep(.wao-logo) { gap: 7px; color: var(--wao-primary-text); }
.home-brand-signature :deep(.wao-logo-symbol) { width: 26px; height: 26px; }
.home-brand-signature :deep(.wao-logo-name) { font-size: 18px; font-weight: 600; letter-spacing: .08em; }
.home-rest-copy h1 { font-size: clamp(20px,3vw,30px); font-weight: 500; }
.home-actions { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 12px; }
.play-hint { display:block; margin-top:12px; color:var(--wao-text-3); font-size:12px; line-height:1.65; }
.rest-entrance { background:linear-gradient(135deg,var(--wao-primary-soft),var(--wao-bg-card));cursor:pointer;font:inherit;font-weight:550;display:inline-flex;align-items:center;gap:9px;flex:none;white-space:nowrap;padding:10px 16px;border:1px solid color-mix(in srgb,var(--wao-primary-text) 25%,var(--wao-line));border-radius:24px;color:var(--wao-primary-text);text-decoration:none;box-shadow:0 5px 18px color-mix(in srgb,var(--wao-primary-text) 9%,transparent);transition:transform .2s,background .2s,box-shadow .2s; }
.rest-entrance span { display:inline-grid;place-items:center;width:20px;height:20px;border-radius:50%;background:color-mix(in srgb,var(--wao-primary-soft) 68%,transparent);transition:transform .2s; }
.rest-entrance:hover { transform:translateY(-2px);background:var(--wao-primary-soft);box-shadow:0 8px 22px color-mix(in srgb,var(--wao-primary-text) 14%,transparent); }
.rest-entrance:hover span { transform: translate(2px,-2px); }
.rest-entrance:focus-visible { outline: 2px solid var(--wao-primary-text); outline-offset: 4px; }
@media (max-width: 1100px) { .home-rest-welcome { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto auto minmax(280px, 1fr); } .home-rest-copy { padding-bottom: 0; } .home-companion-space { height: auto; min-height: 280px; margin: 0 -28px; transform: none; } }
@media (max-width: 600px) { .home-rest-welcome { padding: 20px 20px 0; } .home-companion-space { margin-inline: -20px; } }
@media (prefers-reduced-motion: reduce) { .rest-entrance, .rest-entrance span { transition: none; transform: none !important; } }

.home-rest-welcome.is-wao-time {
  background: var(--wao-time-bg);
  border-color: var(--wao-time-border);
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
}
.home-rest-welcome.is-wao-time .home-day :deep(.overview-details) {
  background-color: var(--wao-time-bg);
}
.home-rest-welcome.is-wao-time .wao-time-signature > span {
  color: var(--wao-time-accent-bright);
  letter-spacing: 0.08em;
}
.wao-time-badge-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--wao-time-mint);
  box-shadow: var(--wao-time-glow);
  flex-shrink: 0;
}
.home-rest-welcome.is-wao-time .home-rest-copy h1 {
  margin: 6px 0 4px;
  font-size: var(--wao-time-hero-size);
  font-weight: 600;
  color: var(--wao-time-text);
  letter-spacing: 0.02em;
}
.wao-time-clock {
  margin: 0 0 8px;
  font-family: var(--wao-font-mono);
  font-size: var(--wao-time-clock-size);
  font-weight: 600;
  line-height: 1.25;
  letter-spacing: 0.08em;
  color: var(--wao-time-accent-bright);
}
.home-rest-welcome.is-wao-time .rest-entrance {
  background: var(--wao-time-btn-bg);
  border-color: var(--wao-time-border-strong);
  color: var(--wao-time-text);
  box-shadow: var(--wao-time-btn-shadow);
}
.home-rest-welcome.is-wao-time .rest-entrance:hover {
  background: var(--wao-time-surface-hover);
  border-color: var(--wao-time-accent);
  box-shadow: var(--wao-time-glow);
}
.home-rest-welcome.is-wao-time .rest-entrance span {
  background: var(--wao-time-accent-soft);
  color: var(--wao-time-accent-bright);
}
</style>
