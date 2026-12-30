<script setup lang="ts">
import type { TodoQuickNlpResult } from '@/utils/todoQuickNlp'

defineProps<{
  parsed: TodoQuickNlpResult
  disabled?: boolean
  compact?: boolean
}>()

const emit = defineEmits<{
  'dismiss-date': []
  'dismiss-priority': []
}>()
</script>

<template>
  <div v-if="parsed.date || parsed.priority" class="todo-nlp-chips" :class="{ compact }" role="status" aria-live="polite">
    <span v-if="parsed.date" class="nlp-chip nlp-chip-date" :title="`截止日期：${parsed.date.due}`">
      <i class="ri-calendar-event-line nlp-chip-icon" aria-hidden="true" />
      <span class="nlp-chip-label">{{ parsed.date.label }}</span>
      <button
        type="button"
        class="nlp-chip-dismiss"
        :disabled="disabled"
        :aria-label="`撤销识别日期 ${parsed.date.label}`"
        title="撤销日期识别"
        @mousedown.prevent
        @click="emit('dismiss-date')"
      >
        <span aria-hidden="true">×</span>
      </button>
    </span>
    <span
      v-if="parsed.priority"
      class="nlp-chip nlp-chip-priority"
      :class="`is-${parsed.priority.priority.toLowerCase()}`"
      :title="`优先级：${parsed.priority.priority}`"
    >
      <i class="ri-flag-fill nlp-chip-icon" aria-hidden="true" />
      <span class="nlp-chip-label">{{ parsed.priority.label }}</span>
      <button
        type="button"
        class="nlp-chip-dismiss"
        :disabled="disabled"
        :aria-label="`撤销识别优先级 ${parsed.priority.label}`"
        title="撤销优先级识别"
        @mousedown.prevent
        @click="emit('dismiss-priority')"
      >
        <span aria-hidden="true">×</span>
      </button>
    </span>
  </div>
</template>

<style scoped>
.todo-nlp-chips {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 6px;
  padding-inline: 4px;
}
.todo-nlp-chips.compact {
  margin-top: 4px;
  padding-inline: 6px;
  padding-bottom: 2px;
}
.nlp-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 24px;
  padding: 1px 4px 1px 8px;
  border-radius: var(--wao-radius-pill);
  border: 1px solid var(--wao-line-control);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  line-height: 1.4;
  white-space: nowrap;
}
.nlp-chip-icon {
  font-size: var(--wao-font-caption);
  flex-shrink: 0;
}
.nlp-chip-label {
  white-space: nowrap;
}
.nlp-chip-date {
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  border-color: var(--wao-primary-line);
}
.nlp-chip-priority.is-p0 {
  background: var(--wao-p0-bg);
  color: var(--wao-p0);
  border-color: var(--wao-danger-line);
}
.nlp-chip-priority.is-p1 {
  background: var(--wao-p1-bg);
  color: var(--wao-p1);
  border-color: var(--wao-warning-line);
}
.nlp-chip-priority.is-p2 {
  background: var(--wao-p2-bg);
  color: var(--wao-p2);
  border-color: var(--wao-primary-line);
}
.nlp-chip-priority.is-p3 {
  background: var(--wao-p3-bg);
  color: var(--wao-p3);
  border-color: var(--wao-line-control);
}
.nlp-chip-dismiss {
  display: inline-grid;
  place-items: center;
  width: 18px;
  height: 18px;
  padding: 0;
  border: 0;
  border-radius: var(--wao-radius-pill);
  background: transparent;
  color: inherit;
  font: inherit;
  line-height: 1;
  cursor: pointer;
  opacity: 0.78;
}
.nlp-chip-dismiss:hover:not(:disabled) {
  opacity: 1;
  background: var(--wao-bg-hover);
}
.nlp-chip-dismiss:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
}
.nlp-chip-dismiss:disabled {
  opacity: 0.45;
  cursor: default;
}
@media (pointer: coarse) {
  .nlp-chip-dismiss {
    width: 28px;
    height: 28px;
  }
}
</style>
