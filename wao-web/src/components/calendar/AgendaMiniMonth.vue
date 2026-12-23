<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { calendarIso } from '@/utils/calendarRange'
import WaoButton from '@/components/ui/WaoButton.vue'
const props = defineProps<{
  selected: string
  today: string
  days: Set<string>
  labels: string[]
}>()
defineEmits<{ select: [day: string] }>()
const pivot = ref(new Date())
watch(
  () => props.selected,
  (s) => {
    pivot.value = new Date(s.slice(0, 7) + '-01T00:00:00')
  },
  { immediate: true },
)
function shift(n: number) {
  pivot.value = new Date(pivot.value.getFullYear(), pivot.value.getMonth() + n, 1)
}
const cells = computed(() => {
  const first = pivot.value
  const offset = (first.getDay() + (props.labels[0] === '日' ? 0 : 6)) % 7
  return Array.from({ length: 42 }, (_, i) => {
    const date = new Date(first.getFullYear(), first.getMonth(), i + 1 - offset)
    const dayOfWeek = date.getDay()
    return {
      iso: calendarIso(date),
      weekend: dayOfWeek === 0 || dayOfWeek === 6,
    }
  })
})
</script>
<template>
  <div class="mini-head">
    <WaoButton variant="ghost" aria-label="小月历上月" @click="shift(-1)"
      ><i class="ri-arrow-left-s-line"
    /></WaoButton>
    <b>{{ pivot.getFullYear() }}年{{ pivot.getMonth() + 1 }}月</b>
    <WaoButton variant="ghost" aria-label="小月历下月" @click="shift(1)"
      ><i class="ri-arrow-right-s-line"
    /></WaoButton>
  </div>
  <div class="mini-grid">
    <span v-for="d in labels" :key="d" class="mini-dow">周{{ d }}</span>
    <button
      v-for="cell in cells"
      :key="cell.iso"
      type="button"
      :aria-label="cell.iso"
      :aria-pressed="selected === cell.iso"
      :class="{
        today: cell.iso === today,
        weekend: cell.weekend,
        other: Number(cell.iso.slice(5, 7)) !== pivot.getMonth() + 1,
        busy: days.has(cell.iso),
      }"
      @click="$emit('select', cell.iso)"
    >
      {{ Number(cell.iso.slice(-2)) }}
    </button>
  </div>
</template>
<style scoped>
.mini-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 32px;
  margin-bottom: 6px;
}
.mini-head b {
  flex: 1;
  text-align: center;
  font-size: var(--wao-font-body);
  font-weight: 500;
  color: var(--wao-text-3);
  font-variant-numeric: tabular-nums;
}
.mini-head button {
  padding: 4px;
  min-height: 0;
  color: var(--wao-text-3);
}
.mini-grid {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  place-items: center;
  gap: 3px 0;
  color: var(--wao-cal-text-muted);
  font-size: var(--wao-font-caption);
  font-variant-numeric: tabular-nums;
}
.mini-dow {
  font-size: var(--wao-cal-time-size);
  color: var(--wao-text-3);
  padding-bottom: 4px;
}
.mini-grid button {
  position: relative;
  cursor: pointer;
  border: 0;
  padding: 0;
  width: 28px;
  height: 28px;
  border-radius: 50%;
  color: var(--wao-text);
  background: transparent;
  font: inherit;
  font-weight: 500;
  transition: background-color 0.12s ease, color 0.12s ease;
}
.mini-grid button.weekend {
  color: var(--wao-text-3);
  font-weight: 400;
}
.mini-grid .other {
  color: var(--wao-text-faint);
  font-weight: 400;
}
.mini-grid .busy::after {
  content: '';
  position: absolute;
  bottom: 2px;
  left: 50%;
  width: 3px;
  height: 3px;
  border-radius: 50%;
  transform: translateX(-50%);
  background: var(--wao-text-weak);
  opacity: 0.7;
}
.mini-grid button:hover:not(.today):not([aria-pressed='true']) {
  background: var(--wao-bg-hover);
}
.mini-grid button[aria-pressed='true']:not(.today) {
  background: var(--wao-bg-hover-2);
  color: var(--wao-text);
  font-weight: 600;
}
.mini-grid button.today {
  background: var(--wao-cal-today-bg, var(--wao-danger-strong));
  color: var(--wao-cal-today-fg, var(--wao-on-primary));
  font-weight: 600;
}
.mini-grid button.today.busy::after {
  background: var(--wao-cal-today-fg, var(--wao-on-primary));
}
</style>
