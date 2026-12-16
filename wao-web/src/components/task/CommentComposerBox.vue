<script setup lang="ts">
import { ref } from 'vue'
import WaoButton from '@/components/ui/WaoButton.vue'

defineProps<{ busy: boolean; uploading: boolean; pending?: boolean; empty: boolean }>()
defineEmits<{ image: [event: Event]; send: [] }>()
const picker = ref<HTMLInputElement>()
const box = ref<HTMLElement>()
function focusText() { box.value?.querySelector('textarea')?.focus() }
</script>

<template>
  <div ref="box" class="comment-box" @click.self="focusText">
    <slot />
    <div class="comment-tools" @click.self="focusText">
      <input ref="picker" type="file" accept="image/*" hidden @change="$emit('image', $event)" />
      <button type="button" class="attach-image" aria-label="添加评论图片" title="添加评论图片"
        :disabled="busy || uploading || pending" @click="picker?.click()">
        <i :class="uploading ? 'ri-loader-4-line spin' : 'ri-attachment-2'" aria-hidden="true"></i>
      </button>
      <WaoButton class="send" variant="ghost" :aria-label="busy ? '发送中' : '发送评论'" title="发送评论（Enter）"
        :loading="busy" :disabled="empty || uploading || pending" @click="$emit('send')">
        <i v-if="!busy" class="ri-arrow-up-line" aria-hidden="true"></i>
      </WaoButton>
    </div>
  </div>
</template>

<style scoped>
.comment-box {
  position: relative;
  min-width: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 4px;
  padding: 9px 7px 7px 12px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  cursor: text;
}
.comment-box:focus-within { border-color: var(--wao-line-control); }
.comment-box :slotted(textarea) {
  width: 100%;
  min-width: 0;
  min-height: 30px;
  max-height: min(240px, 35dvh);
  padding: 0;
  margin: 0;
  border: 0;
  outline: none;
  resize: none;
  field-sizing: content;
  background: transparent;
  color: var(--wao-text);
  font: 400 var(--wao-font-body) / var(--wao-line-body) var(--wao-font);
}
.comment-box :slotted(textarea::placeholder) { color: var(--wao-text-3); }
.comment-tools { display: flex; justify-content: flex-end; align-items: center; gap: 6px; }
.comment-tools button {
  display: inline-grid;
  place-items: center;
  width: 26px;
  min-height: 26px;
  padding: 0;
  border: 0;
  border-radius: var(--wao-radius-pill);
  font-size: var(--wao-font-section);
  cursor: pointer;
}
.attach-image { color: var(--wao-text-3); background: transparent; }
.attach-image:hover:not(:disabled) { color: var(--wao-text); background: var(--wao-bg-hover); }
.comment-tools .send { color: var(--wao-bg-card); background: var(--wao-text); }
.comment-tools .send:hover:not(:disabled) { background: var(--wao-text-2); }
.comment-tools .send:disabled { opacity: 1; background: var(--wao-bg-hover); color: var(--wao-text-weak); }
.comment-tools button:disabled { cursor: default; }
@media (max-width: 760px) {
  .comment-box :slotted(textarea) { font-size: var(--wao-font-reading); }
}
@media (pointer: coarse) {
  .comment-tools button { width: 44px; min-height: 44px; }
}
</style>
