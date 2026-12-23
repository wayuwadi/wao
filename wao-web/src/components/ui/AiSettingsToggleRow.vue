<script setup lang="ts">
import WaoSwitch from './WaoSwitch.vue'
defineProps<{
  modelValue: boolean
  title: string
  description: string
  icon: string
  controlLabel: string
  disabled?: boolean
}>()
const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>()
</script>
<template>
  <label class="ai-auto-row">
    <span class="auto-icon"><i :class="icon" aria-hidden="true"></i></span>
    <span class="auto-description"
      ><strong>{{ title }}</strong
      ><small>{{ description }}</small></span
    >
    <slot />
    <WaoSwitch class="auto-toggle" :model-value="modelValue" :disabled="disabled" :aria-label="controlLabel" @update:model-value="emit('update:modelValue', $event)" />
  </label>
</template>
<style scoped>
.ai-auto-row {
  display: flex;
  gap: 14px;
  align-items: center;
  padding: 14px 0;
  border-bottom: 1px solid var(--wao-divider);
  cursor: pointer;
}
.ai-auto-row:last-child {
  border-bottom: 0;
}
.auto-icon {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border-radius: 9px;
  background: var(--wao-bg-sub);
  color: var(--wao-primary-text);
  flex-shrink: 0;
  font-size: 18px;
}
.auto-description {
  min-width: 0;
  display: grid;
  gap: 3px;
}
strong {
  font-size: 13px;
  font-weight: 600;
}
small {
  color: var(--wao-text-3);
  font-size: 12px;
  line-height: 1.6;
}
.auto-toggle {
  margin-left: auto;
}
</style>
