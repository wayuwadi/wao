<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoField from '@/components/ui/WaoField.vue'
import WaoSwitch from '@/components/ui/WaoSwitch.vue'
import { useWeatherStore } from '@/stores/weather'
import { searchWeatherLocations, type WeatherLocation } from '@/api/weather'
import { weatherAdvice, weatherName, weatherTemperature, weatherErrorMessage, weatherGlance } from '@/utils/weather'
const props = defineProps<{ surface: 'rhythm' | 'calendar'; date: string; toolbar?: boolean; glance?: boolean }>()
const weather = useWeatherStore()
const settingsOpen = ref(false), searching = ref(false), locating = ref(false), searched = ref(false), locationError = ref('')
const locations = ref<WeatherLocation[]>([])
const visible = computed(() => props.surface === 'rhythm' ? weather.prefs.rhythmVisible : weather.prefs.calendarVisible)
const showPanel = computed(() => props.glance || props.surface !== 'calendar' || !props.toolbar || visible.value)
const today = computed(() => weather.days.find(day => day.date === props.date))
const compact = computed(() => props.surface === 'rhythm' || props.toolbar)
const twoDays = computed(() => [0, 1].map(offset => {
  const date = new Date(`${props.date}T00:00:00+08:00`)
  date.setUTCDate(date.getUTCDate() + offset)
  const key = new Date(date.getTime() + 8 * 60 * 60_000).toISOString().slice(0, 10)
  return { label: offset ? '明日' : '今日', date: key, forecast: weather.days.find(day => day.date === key) }
}))
const advice = computed(() => today.value ? weatherAdvice(today.value) : '')
const glanceCondition = computed(() => today.value ? weatherGlance(today.value.code) : null)
const glanceCity = computed(() => weather.prefs.location?.name.split(/\s*[·,，]\s*/)[0]?.trim() || '未设城市')
const glanceLabel = computed(() => {
  if (!weather.loaded) return weather.error ? '天气设置读取失败' : ''
  if (!weather.prefs.location) return '请设置城市'
  if (glanceCondition.value) return glanceCondition.value.text
  if (weather.forecasting) return ''
  if (weather.forecastError || weather.stale) return '暂不可用'
  return '暂无预报'
})
let sequence = 0, active = true, timer: ReturnType<typeof setInterval> | undefined
watch(() => weather.query, () => { sequence++; locations.value = []; searched.value = false; searching.value = false; locating.value = false; locationError.value = '' })
function openSettings() { settingsOpen.value = true }
async function closeSettings() {
  if (weather.saving || searching.value || locating.value) return
  if (weather.dirty) {
    await weather.save()
    if (weather.dirty || weather.error) return
  }
  settingsOpen.value = false
}
const settingsLocked = computed(() => weather.saving || !weather.loaded)
defineExpose({ openSettings })
async function search() {
  const request = ++sequence
  searching.value = true; searched.value = false; locationError.value = ''; locations.value = []
  try { const values = await searchWeatherLocations(weather.query.trim()); if (active && request === sequence) { locations.value = values; searched.value = true } }
  catch (e) { if (active && request === sequence) locationError.value = weatherErrorMessage(e, '城市搜索失败，请重试') }
  finally { if (active && request === sequence) searching.value = false }
}
function locate() {
  const request = ++sequence
  locationError.value = ''
  if (!navigator.geolocation) { locationError.value = '此浏览器不支持定位，请搜索城市'; return }
  locating.value = true
  navigator.geolocation.getCurrentPosition(position => {
    if (!active || request !== sequence) return
    weather.draft.location = { name: '当前位置', latitude: Math.round(position.coords.latitude * 100) / 100, longitude: Math.round(position.coords.longitude * 100) / 100 }
    locating.value = false
  }, () => {
    if (!active || request !== sequence) return
    locating.value = false; locationError.value = '定位未成功，可允许浏览器定位后重试，或直接搜索城市'
  }, { enableHighAccuracy: false, timeout: 10_000, maximumAge: 300_000 })
}
let weatherWindowBlurred = false
const onWeatherBlur = () => { weatherWindowBlurred = true }
const onWeatherFocus = () => { weatherWindowBlurred = false; if (!document.hidden) weather.checkFreshness() }
onMounted(() => { weather.checkFreshness(); if (weather.stale) void weather.refresh(); window.addEventListener('blur', onWeatherBlur); window.addEventListener('focus', onWeatherFocus); timer = setInterval(() => { if (!document.hidden && !weatherWindowBlurred) weather.checkFreshness() }, 60_000) })
onUnmounted(() => { active = false; sequence++; window.removeEventListener('blur', onWeatherBlur); window.removeEventListener('focus', onWeatherFocus); if (timer) clearInterval(timer) })
</script>

<template>
  <section v-if="showPanel" class="weather-panel" :class="{ 'weather-compact': compact, 'weather-toolbar': toolbar, 'weather-glance': glance }" aria-label="天气与卦名设置">
    <template v-if="glance">
      <div class="weather-glance-line" :title="weather.forecastError || weather.error || weather.prefs.location?.name || ''">
        <button
          type="button"
          class="weather-glance-trigger"
          aria-label="天气设置"
          :aria-expanded="settingsOpen"
          @click="settingsOpen ? closeSettings() : openSettings()"
        >
          <i class="weather-glance-icon" :class="glanceCondition ? glanceCondition.icon : 'ri-temp-cold-line'" aria-hidden="true"></i>
          <span v-if="glanceLabel" role="status">{{ weather.loaded && weather.prefs.location ? `${glanceCity} · ${glanceLabel}` : glanceLabel }}</span>
        </button>
        <button v-if="weather.error && !weather.loaded" type="button" class="weather-glance-retry" aria-label="重试读取天气设置" title="重试读取天气设置" @click="weather.load"><i class="ri-refresh-line" /></button>
        <button v-if="weather.loaded && weather.prefs.location && (weather.forecastError || weather.stale)" type="button" class="weather-glance-retry" aria-label="重试更新天气" title="重试更新天气" @click="weather.refresh"><i class="ri-refresh-line" /></button>
      </div>
    </template>
    <template v-else>
    <header><strong>天气<span v-if="weather.prefs.location"> · {{ weather.prefs.location.name }}</span></strong><span v-if="!visible">已隐藏</span><button type="button" @click="settingsOpen ? closeSettings() : openSettings()" :aria-expanded="settingsOpen">天气设置</button></header>
    <p v-if="weather.error" role="alert">{{ weather.error }} <button v-if="!weather.loaded" @click="weather.load">重新读取</button></p>
    <template v-if="visible && weather.loaded">
      <p v-if="!weather.prefs.location">选择城市或使用当前位置，查看天气和出行提醒。</p>
      <p v-else-if="weather.forecastError || weather.stale" role="alert" :title="weather.forecastError || '预报已超过半小时，请更新后查看'">{{ weather.forecastError || '预报已超过半小时，请更新后查看' }} <button @click="weather.refresh">重试更新</button></p>
      <template v-if="weather.forecast && !weather.stale">
        <div v-if="compact" class="weather-two-days">
          <span v-for="day in twoDays" :key="day.date" :title="day.forecast ? weatherAdvice(day.forecast) : ''">
            <b>{{ day.label }}</b>
            <template v-if="day.forecast">{{ weatherName(day.forecast.code) }} · {{ weatherTemperature(day.forecast) }}</template>
            <template v-else>暂无预报</template>
          </span>
          <button type="button" aria-label="刷新天气" title="刷新天气" @click="weather.refresh"><i class="ri-refresh-line" /></button>
          <a href="https://open-meteo.com/" target="_blank" rel="noopener noreferrer" :title="`Open-Meteo · 北京时间 · ${new Date(weather.forecast.fetchedAt).toLocaleString('zh-CN')} 获取`">Open-Meteo</a>
        </div>
        <template v-else>
        <div v-if="today" class="weather-today"><b>{{ date }} · {{ weatherName(today.code) }} · {{ weatherTemperature(today) }}</b><span>降水概率 {{ today.rain === null ? '未知' : `${today.rain}%` }} · 最大风速 {{ today.wind === null ? '未知' : `${today.wind} km/h` }}</span></div>
        <p v-else>该日期不在当前预报范围内。</p>
        <p v-if="advice" class="weather-advice" role="status">出行提醒：{{ advice }}。</p>
        <div class="weather-week"><div v-for="day in weather.days" :key="day.date"><time>{{ day.date.slice(5) }}</time><span>{{ weatherName(day.code) }}</span><span>{{ weatherTemperature(day) }}</span></div></div>
        <small><a href="https://open-meteo.com/" target="_blank" rel="noopener noreferrer">Open-Meteo</a> · 未来 7 日预报（北京时间） · {{ new Date(weather.forecast.fetchedAt).toLocaleString('zh-CN') }} 获取 <button @click="weather.refresh">刷新天气</button></small>
        </template>
      </template>
    </template>
    </template>
  </section>
  <SettingsDialogShell
    v-if="settingsOpen"
    title="天气设置"
    description="选择城市，决定首页与日程里显示的天气。"
    width="560px"
    height="auto"
    appearance="compact"
    icon="ri-sun-cloudy-line"
    :close-disabled="weather.saving || searching || locating"
    @close="closeSettings"
  >
    <form id="weather-settings-form" class="weather-settings" :aria-busy="weather.saving" @submit.prevent="weather.save">
      <section class="weather-group" aria-labelledby="weather-location-title">
        <h3 id="weather-location-title">位置</h3>
        <p class="weather-current"><i class="ri-map-pin-line" aria-hidden="true"></i><span>当前选择</span><strong>{{ weather.draft.location?.name || '尚未选择城市' }}</strong></p>
        <WaoField v-slot="{ id }" label="城市">
          <input :id="id" v-model="weather.query" maxlength="80" placeholder="例如：武汉" :disabled="settingsLocked" @keydown.enter.prevent="search" />
        </WaoField>
        <div class="weather-actions">
          <WaoButton :disabled="settingsLocked || weather.query.trim().length < 2 || searching || locating" @click="search">{{ searching ? '搜索中…' : '搜索城市' }}</WaoButton>
          <WaoButton :disabled="settingsLocked || locating || searching" @click="locate">{{ locating ? '定位中…' : '使用当前位置' }}</WaoButton>
          <WaoButton v-if="weather.draft.location" variant="ghost" :disabled="settingsLocked" @click="weather.draft.location = null">清除位置</WaoButton>
        </div>
        <small>定位需浏览器授权；仅用约公里精度的位置获取天气。城市名称来自 <a href="https://www.geonames.org/" target="_blank" rel="noopener noreferrer">GeoNames</a>。</small>
        <p v-if="locationError" class="weather-alert" role="alert">{{ locationError }}</p><p v-else-if="searched && !locations.length" class="weather-empty">未找到城市，可换用拼音或更完整的城市名。</p>
        <div v-if="locations.length" class="weather-results"><WaoButton v-for="location in locations" :key="`${location.latitude}:${location.longitude}`" size="small" :disabled="settingsLocked" @click="weather.draft.location = location">{{ location.name }}</WaoButton></div>
      </section>
      <section class="weather-group" aria-labelledby="weather-display-title">
        <h3 id="weather-display-title">显示</h3>
        <label class="weather-switch-row"><span>日程显示天气</span><WaoSwitch v-model="weather.draft.calendarVisible" :disabled="settingsLocked" /></label>
        <label class="weather-switch-row"><span>日程显示已保存卦名</span><WaoSwitch v-model="weather.draft.readingsVisible" :disabled="settingsLocked" /></label>
      </section>
    </form>
    <template #footer>
      <div class="weather-footer">
        <p v-if="weather.error" class="weather-alert" role="alert">{{ weather.error }}</p>
        <p v-else-if="weather.message" class="weather-status" role="status">{{ weather.message }}</p>
        <div class="weather-footer-actions">
          <WaoButton :disabled="!weather.dirty || settingsLocked" @click="weather.resetDraft">恢复已保存设置</WaoButton>
          <WaoButton variant="primary" type="submit" form="weather-settings-form" :loading="weather.saving" :disabled="!weather.dirty || searching || locating || !weather.loaded">{{ weather.saving ? '保存中…' : weather.error ? '重试保存天气设置' : '保存天气设置' }}</WaoButton>
        </div>
      </div>
    </template>
  </SettingsDialogShell>
</template>

<style scoped>
.weather-compact{padding:9px 0 0!important;margin:12px 0 0!important;border:0!important;border-top:1px solid #ffffff30!important;border-radius:0!important;background:transparent!important;color:inherit!important;font-size:var(--wao-font-caption)}
.weather-compact header{gap:8px}.weather-compact header strong{flex:initial}.weather-compact header button,.weather-compact .weather-two-days button{background:transparent;color:inherit;border-color:#ffffff40;font-size:var(--wao-font-body);padding:2px 6px}
.weather-compact p{margin:5px 0}.weather-two-days{display:flex;flex-wrap:wrap;align-items:center;gap:6px 14px;margin-top:6px}.weather-two-days>span{display:flex;gap:6px;flex-wrap:wrap}.weather-two-days a{color:inherit;font-size:var(--wao-font-caption);opacity:.75}
.weather-panel{padding:16px 18px;border:1px solid var(--wao-line);border-radius:14px;background:var(--wao-bg-card);margin:14px 0;min-width:0;font-size:var(--wao-font-body);color:var(--wao-text)}
header{display:flex;align-items:center;gap:10px;flex-wrap:wrap}header strong{flex:1;min-width:0;overflow-wrap:anywhere}button{border:1px solid var(--wao-line-control);background:var(--wao-bg-card);color:inherit;border-radius:7px;padding:5px 9px;cursor:pointer}button:disabled{opacity:.55;cursor:default}p{margin:10px 0;line-height:1.7}small{display:block;color:var(--wao-text-3);line-height:1.7}a{color:var(--wao-primary-text)}.weather-today{display:flex;gap:8px 20px;flex-wrap:wrap;margin:12px 0}.weather-advice{padding:9px 12px;border-radius:8px;background:var(--wao-warning-bg);color:var(--wao-warning-strong)}.weather-week{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:6px;margin:12px 0}.weather-week>div{display:flex;flex-direction:column;gap:5px;text-align:center;padding:8px 3px;background:var(--wao-bg-sub);border-radius:8px}@media(max-width:640px){.weather-panel{padding:12px}.weather-week{grid-template-columns:repeat(3,minmax(0,1fr))}}
.weather-toolbar.weather-compact { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 14px; padding: 6px 0 0!important; margin: 0!important; border-top: 1px solid var(--wao-line)!important; }
.weather-toolbar .weather-two-days { margin: 0; }
.weather-toolbar header button, .weather-toolbar .weather-two-days button { border-color: var(--wao-line-control); }
.weather-toolbar header strong { font-weight: 500; }
.weather-glance.weather-toolbar.weather-compact{border:0!important;padding:0!important;gap:0;justify-content:flex-end;max-width:100%}
.weather-glance-line{display:flex;align-items:center;gap:4px;min-height:var(--wao-home-pill-height);min-width:0;white-space:nowrap;font-size:var(--wao-font-caption);color:var(--wao-text-2)}
.weather-glance-trigger{display:inline-flex;align-items:center;gap:6px;min-height:var(--wao-home-pill-height);min-width:0;padding:5px 12px;border:1px solid var(--wao-home-pill-border);border-radius:var(--wao-radius-pill);background:var(--wao-home-pill-bg);box-shadow:var(--wao-home-pill-shadow);color:var(--wao-text-2);font:inherit;font-size:var(--wao-font-caption);transition:background-color .2s ease,border-color .2s ease,color .2s ease}
.weather-glance-trigger:hover,.weather-glance-trigger[aria-expanded="true"]{background:var(--wao-home-pill-hover);border-color:var(--wao-line-strong);color:var(--wao-text)}
.weather-glance-trigger [role="status"]{min-width:0;overflow:hidden;text-overflow:ellipsis}
.weather-glance-icon{font-size:var(--wao-font-section);line-height:1;color:var(--wao-text-3);font-style:normal}
.weather-glance-retry{padding:4px 6px;border:0;background:transparent;color:var(--wao-text-3);font-size:var(--wao-font-body)}
.weather-glance-retry:hover,.weather-glance-retry:focus-visible{color:var(--wao-primary-text)}
@media(max-width:900px){.weather-glance.weather-toolbar.weather-compact{justify-content:flex-start;width:auto}}
</style>

<style scoped>
.weather-settings { display: flex; flex-direction: column; gap: var(--wao-space-3); padding: var(--wao-space-3); }
.weather-group { display: grid; gap: var(--wao-space-2); min-width: 0; }
.weather-group h3 { margin: 0; color: var(--wao-text-3); font-size: var(--wao-font-help); font-weight: var(--wao-weight-heading); }
.weather-settings p { margin: 0; }
.weather-current { display: flex; align-items: center; gap: var(--wao-space-1); min-width: 0; padding: var(--wao-space-1) var(--wao-space-2); border-radius: var(--wao-radius-control); background: var(--wao-bg-sub); color: var(--wao-text-3); font-size: var(--wao-font-help); }
.weather-current strong { min-width: 0; color: var(--wao-text); font-weight: var(--wao-weight-heading); overflow-wrap: anywhere; }
.weather-actions, .weather-results { display: flex; flex-wrap: wrap; gap: var(--wao-space-1); }
.weather-settings small { color: var(--wao-text-3); font-size: var(--wao-font-caption); line-height: 1.6; }
.weather-alert { color: var(--wao-danger-strong); font-size: var(--wao-font-help); }
.weather-empty, .weather-status { color: var(--wao-text-3); font-size: var(--wao-font-help); }
.weather-switch-row { display: flex; align-items: center; justify-content: space-between; gap: var(--wao-space-2); min-height: 44px; padding: var(--wao-space-1) 0; border-bottom: 1px solid var(--wao-divider); cursor: pointer; }
.weather-switch-row:last-child { border-bottom: 0; }
.weather-footer { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: var(--wao-space-1) var(--wao-space-2); }
.weather-footer > p { margin: 0; flex: 1 1 180px; min-width: 0; overflow-wrap: anywhere; }
.weather-footer-actions { display: flex; flex-wrap: wrap; gap: var(--wao-space-1); margin-left: auto; }
@media (max-width: 650px) { .weather-footer-actions { width: 100%; } .weather-footer-actions > * { flex: 1; } }
</style>
