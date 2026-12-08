<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{ title: string; collapsed: boolean; count: number }>()
defineEmits<{ toggle: [] }>()
const label = computed(() => `${props.collapsed ? '展开' : '折叠'}子任务：${props.title}`)
</script>

<template>
  <button type="button" class="quadrant-branch-toggle" :aria-expanded="!collapsed" :aria-label="label"
    :title="label" @click.stop="$emit('toggle')" @keydown.stop @pointerdown.stop @dragstart.stop.prevent>
    <i :class="collapsed ? 'ri-arrow-right-s-line' : 'ri-arrow-down-s-line'" aria-hidden="true"></i>
    <span v-if="collapsed">{{ count }}</span>
  </button>
</template>

<style scoped>
.quadrant-branch-toggle {
  display: inline-flex; align-items: center; justify-content: center; flex: none;
  min-width: 22px; height: 22px; padding: 0 2px; border: 0; border-radius: var(--wao-radius-control);
  background: transparent; color: var(--wao-text-3); font-size: var(--wao-font-help); cursor: pointer;
}
.quadrant-branch-toggle i { font-size: var(--wao-font-section); }
.quadrant-branch-toggle:hover, .quadrant-branch-toggle[aria-expanded="false"] { color: var(--wao-primary-text); }
</style>
