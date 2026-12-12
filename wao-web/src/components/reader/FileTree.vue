<script setup lang="ts">
import type { Entry } from './fileText'
defineProps<{ items: Entry[]; current?: string }>()
defineEmits<{ choose: [entry: Entry]; load: [entry: Entry] }>()
</script>
<template>
  <ul class="tree-list">
    <li v-for="item in items" :key="item.id">
      <details
        v-if="item.dir"
        :open="item.open"
        @toggle="
          ($event.target as HTMLDetailsElement).open && !item.children && $emit('load', item)
        "
      >
        <summary :title="item.relative || item.name">
          <i class="ri-folder-line" /> {{ item.relative || item.name }}
        </summary>
        <FileTree
          v-if="item.children?.length"
          :items="item.children"
          :current="current"
          @choose="$emit('choose', $event)"
          @load="$emit('load', $event)"
        />
        <small v-else>{{ item.children ? '空文件夹' : '正在读取…' }}</small>
      </details>
      <button
        v-else
        :title="item.relative || item.name"
        :aria-current="current === item.id ? 'true' : undefined"
        @click="$emit('choose', item)"
      >
        <i class="ri-file-code-line" /> {{ item.relative || item.name }}
      </button>
    </li>
  </ul>
</template>
<style scoped>
.tree-list {
  list-style: none;
  margin: 0;
  padding: 0;
  min-width: 0;
}
.tree-list :is(.tree-list, small) {
  padding-left: var(--wao-space-2);
}
.tree-list :is(summary, button) {
  box-sizing: border-box;
  width: 100%;
  text-align: left;
  background: transparent;
  color: var(--wao-text-2);
  border: 0;
  border-radius: var(--wao-radius-control);
  padding: var(--wao-space-1);
  font-size: var(--wao-font-help);
  overflow-wrap: anywhere;
  cursor: pointer;
}
.tree-list :is(summary, button):hover {
  background: var(--wao-bg-hover);
}
.tree-list [aria-current='true'] {
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}
@media (pointer: coarse) {
  .tree-list :is(summary, button) {
    min-height: 44px;
  }
}
</style>
