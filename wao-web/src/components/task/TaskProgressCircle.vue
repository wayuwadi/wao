<script setup lang="ts">
import { computed } from 'vue'
import type { Priority, SubtaskState, TaskStatus } from '@/types'
import { PROJECT_PRIORITY_COLORS, PROJECT_PRIORITY_LABELS, TASK_PROGRESS, taskProgressStatus } from '@/utils/projectStatusPresentation'

const props = defineProps<{
  status: TaskStatus | SubtaskState
  priority?: Priority | null
  checkboxLabel?: string
  disabled?: boolean
  size?: 'default' | 'md' | 'sm'
}>()
defineEmits<{ toggle: [] }>()
const progress = computed(() => TASK_PROGRESS[taskProgressStatus(props.status)])
const description = computed(() => {
  const priority = props.priority ? props.priority + ' · ' + PROJECT_PRIORITY_LABELS[props.priority] : '未设置优先级'
  return progress.value.label + ' · ' + priority
})
</script>

<template>
  <span class="task-progress-circle" :class="size && size !== 'default' ? `is-${size}` : undefined" :title="description" :style="{ color: PROJECT_PRIORITY_COLORS[priority ?? 'P3'] }">
    <input v-if="checkboxLabel" type="checkbox" :checked="status === '已完成'" :disabled="disabled"
      :aria-label="checkboxLabel" :aria-description="description" @change="$emit('toggle')" />
    <i :class="progress.icon" :role="checkboxLabel ? undefined : 'img'" :aria-label="checkboxLabel ? undefined : description" :aria-hidden="checkboxLabel ? true : undefined" />
  </span>
</template>

<style scoped>
.task-progress-circle {
  position: relative;
  display: inline-grid;
  place-items: center;
  flex: none;
  vertical-align: middle;
  font-size: var(--wao-font-title);
  line-height: 1;
}
.task-progress-circle.is-md { font-size: var(--wao-task-check-size); }
.task-progress-circle.is-sm { font-size: var(--wao-subtask-check-size); }
.task-progress-circle input { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: pointer; }
.task-progress-circle i { line-height: 1; pointer-events: none; }
.task-progress-circle input:disabled { cursor: not-allowed; }
.task-progress-circle input:disabled + i { opacity: .5; }
.task-progress-circle input:focus-visible + i { outline: 2px solid var(--wao-primary); outline-offset: 1px; border-radius: 50%; }
@media (pointer: coarse) {
  .task-progress-circle input { inset: -6px -2px; width: calc(100% + 4px); height: calc(100% + 12px); }
}
</style>
