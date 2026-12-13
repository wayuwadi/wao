<script setup lang="ts">
defineProps<{ title: string; disabled: boolean }>()
const emit = defineEmits<{ add: [] }>()
function add(event: MouseEvent) {
  // WebKit 鼠标点击按钮时不会自动聚焦，给弹窗保留准确的返回位置。
  if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus({ preventScroll: true })
  emit('add')
}
</script>

<template>
  <button type="button" class="add-subtask" title="添加子任务" :aria-label="`为 ${title} 添加子任务`"
    :disabled="disabled" @click.stop="add"><i class="ri-add-line" aria-hidden="true" /></button>
</template>

<style scoped>
.add-subtask {
  flex: none;
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-3);
  font-size: var(--wao-font-section);
  cursor: pointer;
}
.add-subtask:enabled:is(:hover, :focus-visible) {
  color: var(--wao-primary-text);
  background: var(--wao-primary-soft);
}
.add-subtask:disabled { opacity: .5; cursor: default; }
@media (pointer: coarse) {
  .add-subtask { width: 44px; height: 44px; }
}
</style>
