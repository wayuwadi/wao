<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{ scope: string; today: string }>()
const calendarText = computed(() => {
  if (props.scope === 'today') return String(Number(props.today.slice(-2)))
  if (props.scope === 'week') return ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'][new Date(props.today + 'T00:00:00Z').getUTCDay()]
  return undefined
})
</script>

<template>
  <span class="smart-icon" aria-hidden="true" :data-day="calendarText">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round">
      <g v-if="scope === 'all'">
        <path d="M7 2h10M4.5 5H19.5" />
        <rect x="2" y="8" width="20" height="14" rx="3.5" />
      </g>
      <g v-else-if="scope === 'tomorrow'">
        <path d="M5 21v-3a7 7 0 0 1 14 0v3M2 21h20M2 16h.5M21.5 16h.5M4.5 10l.8.8M19.5 10l-.8.8M12 8V2m-3 3 3-3 3 3" />
      </g>
      <g v-else-if="scope === 'inbox'">
        <path d="M2 13.5 5.2 6A3.3 3.3 0 0 1 8.3 4h7.4a3.3 3.3 0 0 1 3.1 2L22 13.5V18a3 3 0 0 1-3 3H5a3 3 0 0 1-3-3z" />
        <path d="M2 13h6l1.5 3h5l1.5-3h6" />
      </g>
      <g v-else>
        <rect x="2.7" y="3" width="18.6" height="18" rx="4" />
        <path d="M3 7.6h18" />
      </g>
    </svg>
  </span>
</template>

<style scoped>
.smart-icon { position:relative; flex:none; width:17px; height:17px; }
svg { display:block; width:100%; height:100%; }
.smart-icon[data-day]::after {
  content:attr(data-day); position:absolute; inset:0; display:flex; align-items:center; justify-content:center; white-space:nowrap; overflow-wrap:normal; word-break:normal;
  font:var(--wao-weight-heading) var(--wao-font-caption)/1 var(--wao-font);
  transform:translateY(10%) scale(.65); letter-spacing:-.04em;
}
</style>
