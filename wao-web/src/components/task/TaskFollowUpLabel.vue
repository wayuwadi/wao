<script setup lang="ts">
import { computed } from 'vue'
import type { Task } from '@/types'
import { taskFollowUpLabel } from '@/utils/taskFollowUp'
import TaskCommentPreview from './TaskCommentPreview.vue'

const props = defineProps<{
  task: Task
  today: string
  taskId?: string
  subId?: string
}>()
const label = computed(() => taskFollowUpLabel(props.task, props.today))
</script>

<template>
  <TaskCommentPreview
    v-if="label && taskId"
    v-slot="{ triggerAttrs }"
    trigger-mode="click"
    auto-focus-composer
    :title="task.title"
    :comments="task.comments"
    :task-id="taskId"
    :sub-id="subId"
  >
    <button
      v-bind="triggerAttrs"
      type="button"
      class="follow-up follow-up-trigger"
      :title="`${label}，点击快速评论`"
    >
      {{ label }}
    </button>
  </TaskCommentPreview>
  <span v-else-if="label" class="follow-up">{{ label }}</span>
</template>

<style scoped>
.follow-up {
  color: var(--wao-text-weak);
  font-size: var(--wao-font-caption);
  white-space: nowrap;
}
.follow-up-trigger {
  border: 0;
  padding: 2px 6px;
  border-radius: var(--wao-radius-control);
  background: transparent;
  cursor: pointer;
}
.follow-up-trigger:hover,
.follow-up-trigger:focus-visible,
.follow-up-trigger[aria-expanded='true'] {
  background: var(--wao-bg-hover);
  color: var(--wao-primary-text);
}
</style>
