<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{
  title: string
  collapsed: boolean
  count: number
  doneCount?: number
  ariaLabel?: string
}>()
defineEmits<{ toggle: [] }>()

const label = computed(() => props.ariaLabel ?? `${props.collapsed ? '展开' : '折叠'}子任务：${props.title}`)
const hasProgress = computed(() => (props.doneCount ?? 0) > 0)
const badgeText = computed(() => (hasProgress.value ? `${props.doneCount}/${props.count}` : String(props.count)))
const tooltip = computed(() =>
  hasProgress.value
    ? `${label.value}（已完成 ${props.doneCount} / 共 ${props.count} 项）`
    : `${label.value}（共 ${props.count} 项）`,
)
</script>

<template>
  <button
    type="button"
    class="quadrant-branch-toggle"
    :class="{ 'is-collapsed': collapsed, 'is-all-done': hasProgress && doneCount === count }"
    :aria-expanded="!collapsed"
    :aria-label="label"
    :title="tooltip"
    @click.stop="$emit('toggle')"
    @keydown.stop
    @pointerdown.stop
    @dragstart.stop.prevent
  >
    <i class="ri-arrow-down-s-line branch-chevron" aria-hidden="true"></i>
    <span class="branch-count">{{ badgeText }}</span>
  </button>
</template>

<style scoped>
.quadrant-branch-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 2px;
  flex: none;
  height: 20px;
  padding: 0 5px 0 3px;
  border: 1px solid var(--wao-subtask-pill-border);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-subtask-pill-bg);
  color: var(--wao-text-3);
  font-family: var(--wao-font);
  font-size: var(--wao-font-caption);
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}
.branch-chevron {
  font-size: var(--wao-font-body);
  line-height: 1;
  transition: transform 0.16s ease;
}
.quadrant-branch-toggle.is-collapsed .branch-chevron {
  transform: rotate(-90deg);
}
.quadrant-branch-toggle.is-collapsed {
  background: var(--wao-subtask-pill-hover-bg);
  border-color: var(--wao-subtask-pill-hover-border);
  color: var(--wao-primary-text);
}
.quadrant-branch-toggle.is-all-done:not(.is-collapsed) {
  color: var(--wao-success-strong);
}
.quadrant-branch-toggle:hover,
.quadrant-branch-toggle:focus-visible {
  background: var(--wao-subtask-pill-hover-bg);
  border-color: var(--wao-subtask-pill-hover-border);
  color: var(--wao-primary-text);
}
.quadrant-branch-toggle.is-collapsed:hover,
.quadrant-branch-toggle.is-collapsed:focus-visible {
  background: var(--wao-subtask-pill-collapsed-hover-bg);
  border-color: var(--wao-subtask-pill-collapsed-hover-border);
  color: var(--wao-primary-text);
}
.quadrant-branch-toggle:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
}
@media (prefers-reduced-motion: reduce) {
  .quadrant-branch-toggle,
  .branch-chevron {
    transition: none;
  }
}
@media (pointer: coarse) {
  .quadrant-branch-toggle {
    min-height: 28px;
    padding: 0 8px 0 6px;
  }
}
</style>
