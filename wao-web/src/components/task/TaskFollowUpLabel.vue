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
    v-if="taskId"
    v-slot="{ triggerAttrs, composeAttrs, canComment }"
    :title="task.title"
    :comments="task.comments"
    :task-id="taskId"
    :sub-id="subId"
  >
    <span class="comment-entry">
      <button v-if="canComment" v-bind="composeAttrs" type="button" class="quick-comment"
        title="快速评论" :aria-label="`为 ${task.title} 写评论`">
        <i class="ri-chat-1-line" aria-hidden="true" />
      </button>
      <button v-if="label" v-bind="triggerAttrs" type="button" class="follow-up follow-up-trigger">
        {{ label }}
      </button>
    </span>
  </TaskCommentPreview>
  <span v-else-if="label" class="follow-up">{{ label }}</span>
</template>

<style scoped>
.comment-entry { display:inline-flex; align-items:center; flex:none; }
.quick-comment {
  display:grid; place-items:center; width:26px; height:26px; padding:0;
  border:0; border-radius:var(--wao-radius-control); background:transparent;
  color:var(--wao-text-3); font-size:var(--wao-font-section); cursor:pointer;
}
.quick-comment:is(:hover, :focus-visible, [aria-expanded="true"]) {
  color:var(--wao-primary-text); background:var(--wao-primary-soft);
}
@media (hover:hover) and (pointer:fine) {
  .quick-comment:not([aria-expanded="true"]) { opacity:0; }
  :is(.quadrant-task, .checklist-row):is(:hover, :focus-within) .quick-comment { opacity:1; }
}
@media (pointer:coarse) { .quick-comment { width:44px; height:44px; } }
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
