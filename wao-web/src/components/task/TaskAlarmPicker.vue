<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { shiftDay } from '@/utils/taskDeadline'
import { localMinute } from '@/composables/taskAlarms'

const value = defineModel<string>({ required: true })
defineProps<{ disabled: boolean }>()
const emit = defineEmits<{ submit: []; valid: [valid: boolean] }>()
const pad = (n: number) => String(n).padStart(2, '0')
const day = computed(() => value.value.slice(0, 10))
const time = computed(() => value.value.slice(11))
const now = ref(localMinute(Date.now()))
const today = computed(() => now.value.slice(0, 10))
const tomorrow = computed(() => shiftDay(today.value, 1))
const month = ref(day.value.slice(0, 7))
const calendar = ref<HTMLElement>()
const clock = ref<HTMLElement>()
const valid = computed(() => /^([01]\d|2[0-3]):[0-5]\d$/.test(time.value))
const canSave = computed(() => valid.value && value.value > now.value)
watch(canSave, ok => emit('valid', ok), { immediate: true })
const days = computed(() => {
  const first = month.value + '-01'
  const start = shiftDay(first, -(new Date(first + 'T00:00Z').getUTCDay() + 6) % 7)
  return Array.from({ length: 42 }, (_, i) => shiftDay(start, i))
})
const shortcuts = [
  { label: '10 分钟后', minutes: 10 }, { label: '30 分钟后', minutes: 30 },
  { label: '1 小时后', minutes: 60 }, { label: '明早 9 点', minutes: 0 },
]
let timer: number | undefined
let windowBlurred = false
const isActive = () => (typeof document === 'undefined' || !document.hidden) && !windowBlurred
const syncNow = () => { if (isActive()) now.value = localMinute(Date.now()) }
const onWindowBlur = () => { windowBlurred = true }
const onWindowFocus = () => { windowBlurred = false; syncNow() }
const onVisibilityChange = () => { syncNow() }
onMounted(() => {
  window.addEventListener('blur', onWindowBlur)
  window.addEventListener('focus', onWindowFocus)
  document.addEventListener('visibilitychange', onVisibilityChange)
  timer = window.setInterval(() => { if (isActive()) now.value = localMinute(Date.now()) }, 15000)
})
onBeforeUnmount(() => {
  if (timer !== undefined) window.clearInterval(timer)
  window.removeEventListener('blur', onWindowBlur)
  window.removeEventListener('focus', onWindowFocus)
  document.removeEventListener('visibilitychange', onVisibilityChange)
})
function later(minutes: number) {
  now.value = localMinute(Date.now())
  value.value = minutes ? localMinute(Date.now() + minutes * 60000) : tomorrow.value + 'T09:00'
  month.value = day.value.slice(0, 7)
}
function choose(date: string) {
  value.value = date + 'T' + time.value
  month.value = date.slice(0, 7)
}
function browse(delta: number) {
  const date = new Date(month.value + '-01T00:00Z')
  date.setUTCMonth(date.getUTCMonth() + delta)
  month.value = date.toISOString().slice(0, 7)
}
function move(event: KeyboardEvent, date: string) {
  const delta = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key]
  if (!delta) return
  event.preventDefault()
  const next = shiftDay(date, delta)
  if (next < today.value) return
  choose(next)
  void nextTick(() => calendar.value?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus())
}
function typeTime(event: Event) {
  const input = event.target as HTMLInputElement
  const raw = input.value.replace('：', ':')
  value.value = day.value + 'T' + raw.replace(/^(\d{2})(\d{2})$/, '$1:$2').replace(/^(\d):(\d{2})$/, '0$1:$2')
}
function setPart(index: number, part: number) {
  const parts = valid.value ? time.value.split(':') : ['00', '00']
  parts[index] = pad(part)
  value.value = day.value + 'T' + parts.join(':')
}
watch(day, date => { month.value = date.slice(0, 7) })
watch(time, async () => {
  await nextTick()
  clock.value?.querySelectorAll<HTMLElement>('[aria-pressed="true"]').forEach(item => {
    const list = item.parentElement!
    list.scrollTop = item.offsetTop - Math.floor((list.clientHeight / item.offsetHeight - 1) / 2) * item.offsetHeight
  })
}, { immediate: true })
</script>
<template>
  <fieldset :disabled="disabled">
    <div class="shortcuts">
      <button v-for="s in shortcuts" :key="s.label" type="button" @click="later(s.minutes)">{{ s.label }}</button>
    </div>
    <div class="picker">
      <div>
        <div class="nav">
          <strong>{{ month.slice(0,4) }} 年 {{ Number(month.slice(5)) }} 月</strong>
          <button type="button" @click="choose(today)">今天</button>
          <button type="button" aria-label="上个月" :disabled="month <= today.slice(0,7)" @click="browse(-1)"><i class="ri-arrow-left-s-line" /></button>
          <button type="button" aria-label="下个月" @click="browse(1)"><i class="ri-arrow-right-s-line" /></button>
        </div>
        <div ref="calendar" class="days">
          <span v-for="w in '一二三四五六日'" :key="w">{{ w }}</span>
          <button v-for="date in days" :key="date" type="button" :aria-label="date" :aria-pressed="date === day"
            :class="{ outside: !date.startsWith(month) }" :aria-current="date === today ? 'date' : undefined"
            :tabindex="date === (day.startsWith(month) ? day : month + '-01') ? 0 : -1" :disabled="date < today"
            @click="choose(date)" @keydown="move($event, date)">{{ Number(date.slice(8)) }}</button>
        </div>
      </div>
      <div class="clock">
        <input type="text" inputmode="numeric" aria-label="提醒时间，24 小时制" placeholder="HH:mm" maxlength="5" :value="time"
          @focus="($event.target as HTMLInputElement).select()" @input="typeTime" @keydown.enter.prevent="canSave && emit('submit')" />
        <div ref="clock" class="parts">
          <div v-for="(count, index) in [24, 60]" :key="count">
            <span>{{ index ? '分钟' : '小时' }}</span>
            <div class="values">
              <button v-for="n in count" :key="n" type="button" tabindex="-1" :aria-label="(n-1) + (index ? '分' : '时')"
                :aria-pressed="valid && time.split(':')[index] === pad(n-1)" @click="setPart(index, n-1)">{{ pad(n-1) }}</button>
            </div>
          </div>
        </div>
      </div>
    </div>
    <div class="summary" role="status">
      <i class="ri-alarm-line" aria-hidden="true" />
      <template v-if="!valid">请输入 24 小时制时间，如 09:30</template>
      <template v-else-if="value <= now">请选择未来的提醒时间</template>
      <template v-else>{{ day === today ? '今天' : day === tomorrow ? '明天' : day }} {{ time }} 提醒（本机时间）</template>
    </div>
  </fieldset>
</template>
<style scoped>
fieldset { --cell: 34px; min-width: 0; padding: 0; margin: 0; border: 0; font-variant-numeric: tabular-nums; }
button, input { font: inherit; color: inherit; border-radius: var(--wao-radius-control); background: transparent; }
button { min-height: var(--cell); padding: 0; border: 0; cursor: pointer; }
button:disabled { opacity: .34; cursor: default; }
button:hover:enabled, .summary { background: var(--wao-primary-soft); color: var(--wao-primary-text); }
button:focus-visible, input:focus { outline: 2px solid var(--wao-primary); outline-offset: -2px; }
.shortcuts, .days, .picker, .parts { display: grid; }
.shortcuts { grid-template-columns: repeat(4, 1fr); gap: var(--wao-space-1); }
.shortcuts button { border: 1px solid var(--wao-line-control); font-size: var(--wao-font-help); }
.picker { grid-template-columns: minmax(0, 1fr) 144px; gap: var(--wao-space-2); margin-block: var(--wao-space-2); }
.nav, .summary { display: flex; align-items: center; gap: var(--wao-space-1); }
.nav strong { margin-right: auto; }
.nav button { min-width: var(--cell); color: var(--wao-primary-text); }
.days { grid-template-columns: repeat(7, 1fr); }
span, .outside { color: var(--wao-text-3); }
span { display: grid; place-items: center; height: var(--cell); font-size: var(--wao-font-help); }
[aria-current] { color: var(--wao-primary-text); font-weight: var(--wao-weight-heading); }
button[aria-pressed=true], button[aria-pressed=true]:hover:enabled { color: var(--wao-on-primary); background: var(--wao-primary); }
.clock { padding-left: var(--wao-space-2); border-left: 1px solid var(--wao-divider); }
input { width: 100%; box-sizing: border-box; min-height: var(--cell); border: 1px solid var(--wao-line-control); text-align: center; font-size: var(--wao-font-section); }
.parts { grid-template-columns: 1fr 1fr; gap: var(--wao-space-1); }
.values { position: relative; overflow-y: auto; scroll-snap-type: y proximity; height: calc(6 * var(--cell)); overscroll-behavior: contain; scrollbar-width: thin; }
.values button { scroll-snap-align: start; display: block; width: 100%; }
.summary { padding: var(--wao-space-1) var(--wao-space-2); border-radius: var(--wao-radius-control); }
@media (pointer: coarse) { fieldset { --cell: 44px; } }
@media (max-width: 540px) {
  .picker { grid-template-columns: 1fr; }
  .clock { padding: 0; border: 0; }
  .values { height: calc(3 * var(--cell)); }
  .shortcuts { grid-template-columns: repeat(2, 1fr); }
}
</style>
