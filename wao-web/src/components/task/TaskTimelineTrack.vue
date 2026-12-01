<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { Task } from '@/types'
import type { todoTimelinePlacement } from '@/utils/todoViewSettings'

const props = defineProps<{
  task: Task; days: string[]; today: string; selectedDay: string; color: string
  placement?: ReturnType<typeof todoTimelinePlacement>; disabled: boolean
}>()
const emit = defineEmits<{ schedule: [first: string, last: string]; open: [] }>()
const track = ref<HTMLElement>()
const selection = ref<{ anchor: number; end: number; pointer: number | null; onMarker: boolean }>()
const range = computed(() => {
  const s = selection.value
  return s && { from: Math.min(s.anchor, s.end), to: Math.max(s.anchor, s.end) }
})
function cancel() { selection.value = undefined }
watch(() => [props.days[0], props.task.id, props.task.start, props.task.startAt, props.task.endAt, props.disabled], cancel)
function column(x: number) {
  const box = track.value!.getBoundingClientRect()
  return Math.max(0, Math.min(props.days.length - 1, Math.floor((x - box.left) * props.days.length / box.width)))
}
function down(e: PointerEvent) {
  if (props.disabled || e.button !== 0 || selection.value?.pointer != null) return
  const day = column(e.clientX)
  selection.value = { anchor: day, end: day, pointer: e.pointerId, onMarker: !!(e.target as Element).closest('button') }
  track.value!.focus({ preventScroll: true })
  track.value!.setPointerCapture(e.pointerId)
}
function move(e: PointerEvent) {
  if (selection.value && selection.value.pointer === e.pointerId) selection.value.end = column(e.clientX)
}
function commit() {
  const dates = range.value
  cancel()
  if (dates && !props.disabled) emit('schedule', props.days[dates.from]!, props.days[dates.to]!)
}
function up(e: PointerEvent) {
  if (!selection.value || selection.value.pointer !== e.pointerId) return
  move(e)
  if (selection.value.onMarker && selection.value.anchor === selection.value.end) {
    cancel()
    emit('open')
  } else commit()
}
function key(e: KeyboardEvent) {
  if (props.disabled || e.target !== track.value) return
  if (e.key === 'Escape' && selection.value) { e.preventDefault(); e.stopPropagation(); cancel(); return }
  if (!['ArrowLeft','ArrowRight','Enter',' '].includes(e.key) || selection.value?.pointer != null) return
  e.preventDefault()
  const current = selection.value
  if (current && (e.key === 'Enter' || e.key === ' ')) { commit(); return }
  const initial = Math.max(0, (props.placement?.execution?.from ?? props.days.indexOf(props.today) + 1) - 1)
  const step = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0
  const end = Math.max(0, Math.min(props.days.length - 1, (current?.end ?? initial) + step))
  selection.value = { anchor: e.shiftKey ? current?.anchor ?? initial : end, end, pointer: null, onMarker: false }
}
</script>

<template>
  <div ref="track" class="timeline-track timeline-bars" :class="{ editable: !disabled }"
    :tabindex="disabled ? undefined : 0" :aria-label="`${task.title} 执行排期`"
    title="拖选执行日期；键盘方向键选日，Shift 加方向键扩选，回车保存"
    @pointerdown="down" @pointermove="move" @pointerup="up" @pointercancel="cancel" @lostpointercapture="cancel"
    @keydown="key" @keydown.esc="cancel" @blur="selection?.pointer == null && cancel()">
    <span v-if="days.includes(today)" class="day-guide" :style="{gridColumn:days.indexOf(today)+1}" />
    <span v-if="selectedDay" class="day-guide chosen" :style="{gridColumn:days.indexOf(selectedDay)+1}" />
    <button v-if="placement?.execution" type="button" class="timeline-execution"
      :style="{gridColumn:`${placement.execution.from} / ${placement.execution.to}`, '--bar-color':color}"
      :title="`${task.startAt || task.start} — ${task.endAt || task.start}`" :aria-label="`执行安排：${task.title}`"
      @click="($event.detail === 0 || disabled) && emit('open')"></button>
    <button v-if="placement?.deadline" type="button" class="timeline-deadline" :style="{gridColumn:placement.deadline}"
      :title="`截止 ${task.due}`" :aria-label="`${task.title} 截止 ${task.due}`"
      @click="($event.detail === 0 || disabled) && emit('open')"><i class="ri-flag-fill" /></button>
    <span v-if="range" class="range-preview" :style="{gridColumn:`${range.from+1} / ${range.to+2}`}">
      {{ days[range.from]?.slice(5) }}<template v-if="range.to !== range.from"> – {{ days[range.to]?.slice(5) }}</template>
    </span>
  </div>
</template>

<style scoped>
.timeline-bars { position:relative; background-image:linear-gradient(to left,var(--wao-line) 1px,transparent 1px); background-size:calc(100% / 14) 100%; }
.editable { cursor:crosshair; touch-action:pan-y; user-select:none; }
.timeline-bars:focus-visible { outline:2px solid var(--wao-primary); outline-offset:-2px; }
.timeline-bars > * { grid-row:1; }
.day-guide { align-self:stretch; background:var(--wao-bg-sub); pointer-events:none; }
.chosen { background:var(--wao-primary-soft); }
.timeline-execution,.range-preview { min-width:0; height:20px; margin:0 2px; border-radius:var(--wao-radius-control); }
.timeline-execution { border:1px solid var(--bar-color); border-inline-start-width:3px; background:color-mix(in srgb,var(--bar-color) 20%,var(--wao-bg-card)); cursor:pointer; }
.timeline-deadline { justify-self:center; position:relative; height:34px; width:28px; border:0; background:transparent; color:var(--wao-primary-text); cursor:pointer; }
.range-preview { position:relative; overflow:hidden; text-align:center; white-space:nowrap; background:var(--wao-primary); color:var(--wao-on-primary); font-size:var(--wao-font-caption); pointer-events:none; }
</style>
