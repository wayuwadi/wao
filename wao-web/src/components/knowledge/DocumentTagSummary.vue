<script setup lang="ts">
import TaskLabelChip from '@/components/task/TaskLabelChip.vue'

defineProps<{ tags?: string[] }>()
</script>

<template>
  <span v-if="tags?.length" class="tag-summary" :title="tags.join('、')">
    <TaskLabelChip v-for="tag in tags.slice(0, 2)" :key="tag" :tag="tag" />
    <span v-if="tags.length > 2">+{{ tags.length - 2 }}</span>
  </span>
</template>

<style scoped>
.tag-summary {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 32%;
  min-width: 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
</style>
