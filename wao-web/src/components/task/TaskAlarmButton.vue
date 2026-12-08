<script setup lang="ts">
import { computed } from 'vue'
import { alarmKey, localMinute, useTaskAlarms } from '@/composables/taskAlarms'
const props = defineProps<{ taskId: string; subId?: string | null; compact?: boolean }>()
const alarms = useTaskAlarms()
const key = computed(() => alarmKey(props.taskId, props.subId))
const at = computed(() => alarms?.items.value[key.value])
const time = computed(() => at.value ? localMinute(at.value).replace('T', ' ') : '')
const label = computed(() => (time.value ? '修改闹钟 ' + time.value : '设置闹钟') + ' · ' + (alarms?.target(key.value).title || '任务'))
</script>
<template>
  <button v-if="alarms && (at || !alarms.target(key).closed)" type="button" class="alarm-button"
    :class="{ scheduled: at, compact }" :aria-label="label" :title="label" @click.stop="alarms.show(key)">
    <i :class="at ? 'ri-alarm-fill' : 'ri-alarm-line'" aria-hidden="true" />
    <span v-if="!compact">{{ time ? time.slice(5) : '闹钟' }}</span>
  </button>
</template>
<style scoped>
.alarm-button { display:inline-flex; align-items:center; justify-content:center; gap:var(--wao-space-1); min-width:32px; min-height:32px; padding:0 var(--wao-space-1); color:var(--wao-text-2); background:transparent; border:0; border-radius:var(--wao-radius-control); font:inherit; cursor:pointer; white-space:nowrap; }
.alarm-button.compact { flex:none; color:var(--wao-text-3); }
.alarm-button.scheduled,.alarm-button:hover,.alarm-button:focus-visible { color:var(--wao-primary); background:var(--wao-bg-sub); }
@media(pointer:coarse) { .alarm-button { min-width:44px; min-height:44px; } }
</style>
