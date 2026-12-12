<script setup lang="ts">
import { computed } from 'vue'
import type { WorkbenchEntry } from '@/composables/workbench'

const props = defineProps<{ entry: WorkbenchEntry }>()
const colors: Record<string, string> = {
  home: 'home', communication: 'communication', notes: 'notes', todo: 'todo', knowledge: 'knowledge',
  files: 'files', drawings: 'drawings', vault: 'vault', calendar: 'calendar', habits: 'vault',
  'reference-images': 'notes', 'digital-members': 'drawings', lookup: 'communication',
  'text-polish': 'knowledge', automation: 'notes', capabilities: 'vault', dashboard: 'todo',
  'request-monitoring': 'calendar', settings: 'home', changelog: 'files',
}
const tone = computed(() => colors[props.entry.id] ?? (props.entry.id.startsWith('link:') ? 'vault' : 'knowledge'))
</script>

<template>
  <span class="workbench-icon" aria-hidden="true"
    :style="{ '--start': 'var(--wao-nav-icon-' + tone + '-1)', '--end': 'var(--wao-nav-icon-' + tone + '-2)' }">
    <i :class="entry.icon" />
  </span>
</template>

<style scoped>
.workbench-icon {
  width: var(--icon-size, 38px);
  aspect-ratio: 1;
  flex: none;
  border-radius: var(--wao-radius-nav);
  display: grid;
  place-items: center;
  font-size: calc(var(--icon-size, var(--wao-control-height)) * .58);
  line-height: 1;
  color: var(--wao-on-primary);
  background: linear-gradient(145deg, var(--start), var(--end));
}
</style>
