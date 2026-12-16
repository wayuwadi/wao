<script setup lang="ts">
import TaskLabelChip from './TaskLabelChip.vue'
defineProps<{ tags?: readonly string[] }>()
</script>

<template>
  <span v-if="tags?.length" class="row-labels" :aria-label="'标签 ' + tags.join('、')">
    <TaskLabelChip v-for="tag in tags.slice(0, 2)" :key="tag" :tag="tag" />
    <span v-if="tags.length > 2" class="more-labels" :title="tags.slice(2).join('、')">+{{ tags.length - 2 }}</span>
  </span>
</template>

<style scoped>
.row-labels { display:inline-flex; gap:4px; min-width:0; max-width:45%; align-items:center; }
.row-labels .label-chip { max-width:88px; }
.more-labels {
  flex-shrink:0; color:var(--wao-text-2); background:var(--wao-bg-hover-2);
  font:400 var(--wao-font-caption)/1.5 var(--wao-font); padding:1px 6px; border-radius:var(--wao-radius-pill);
}
</style>
