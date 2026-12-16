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
  return Array.from({ length: 42 }, (_, i) =>
    calendarIso(new Date(first.getFullYear(), first.getMonth(), i + 1 - offset)),
  )
})
</script>
<template>
  <div class="mini-head">
    <b>{{ pivot.getFullYear() }} 年 {{ pivot.getMonth() + 1 }} 月</b>
    <WaoButton variant="ghost" aria-label="小月历上月" @click="shift(-1)"
      ><i class="ri-arrow-left-s-line"
    /></WaoButton>
    <WaoButton variant="ghost" aria-label="小月历下月" @click="shift(1)"
      ><i class="ri-arrow-right-s-line"
    /></WaoButton>
  </div>
  <div class="mini-grid">
    <span v-for="d in labels" :key="d">{{ d }}</span>
    <button
      v-for="d in cells"
      :key="d"
      type="button"
      :aria-label="d"
      :aria-pressed="selected === d"
      :class="{
        today: d === today,
        other: Number(d.slice(5, 7)) !== pivot.getMonth() + 1,
        busy: days.has(d),
      }"
      @click="$emit('select', d)"
    >
      {{ Number(d.slice(-2)) }}
    </button>
  </div>
</template>
<style scoped>
.mini-head {
  display: flex;
  align-items: center;
  margin-top: var(--wao-space-2);
}
.mini-head b {
  flex: 1;
  font-size: var(--wao-font-body);
}
.mini-head button {
  padding: var(--wao-space-1);
  min-height: 0;
}
.mini-grid {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  place-items: center;
  gap: 4px 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.mini-grid button {
  cursor: pointer;
  border: 0;
  padding: 0;
  width: 28px;
  height: 28px;
  border-radius: 50%;
  color: var(--wao-text);
  background: transparent;
  font: inherit;
}
.mini-grid .other {
  color: var(--wao-text-weak);
}
.mini-grid .busy {
  text-decoration: underline;
  text-underline-offset: 3px;
}
.mini-grid button:hover,
.mini-grid button[aria-pressed='true'] {
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}
.mini-grid button.today {
  outline: 1px solid var(--wao-primary);
}
</style>
