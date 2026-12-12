<script setup lang="ts">
import { computed, ref } from 'vue'
import { useWallClock } from '@/composables/now'
import { clockTime } from '@/utils/time'

const now = ref(new Date())
useWallClock(now)
const time = computed(() => clockTime(now.value))
const date = computed(() => now.value.toLocaleDateString('zh-CN', { dateStyle: 'full' }))
</script>

<template>
  <time class="header-clock wao-tabular" :datetime="time" :title="date" :aria-label="`本地时间 ${time}`">{{ time }}</time>
</template>

<style scoped>
.header-clock {
  padding-inline-start: var(--wao-space-2);
  border-inline-start: 1px solid var(--wao-line-control);
  color: var(--wao-text);
  font-size: var(--wao-font-section);
  font-weight: 600;
  line-height: 1.25;
  white-space: nowrap;
}
</style>
