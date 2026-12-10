<script setup lang="ts">
withDefaults(defineProps<{
  icon: string
  tone?: 'neutral' | 'accent' | 'success' | 'warning' | 'danger'
  variant?: 'plain' | 'tile'
}>(), { tone: 'neutral', variant: 'plain' })
</script>

<template>
  <span class="wao-action-icon" :class="['tone-' + tone, variant]" aria-hidden="true">
    <i :class="icon" />
  </span>
</template>

<style scoped>
.wao-action-icon {
  display: inline-grid;
  place-items: center;
  flex: none;
  color: var(--icon-color, inherit);
  font-size: var(--wao-font-section);
  line-height: 1;
  vertical-align: middle;
}
.wao-action-icon > i { font-style: normal; }
.tone-neutral { --icon-surface: var(--wao-bg-hover-2); }
.tone-accent {
  --icon-color: var(--wao-primary-text);
  --icon-surface: var(--wao-primary-soft);
}
.tone-success {
  --icon-color: var(--wao-success-strong);
  --icon-surface: var(--wao-success-bg);
}
.tone-warning {
  --icon-color: var(--wao-warning-strong);
  --icon-surface: var(--wao-warning-bg);
}
.tone-danger {
  --icon-color: var(--wao-danger-strong);
  --icon-surface: var(--wao-danger-bg);
}
.tile {
  inline-size: 1.5em;
  block-size: 1.5em;
  border-radius: var(--wao-radius-checkbox);
  background: var(--icon-surface);
}
</style>
