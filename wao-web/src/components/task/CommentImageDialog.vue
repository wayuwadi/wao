<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'

withDefaults(defineProps<{ src: string; label?: string }>(), { label: '评论原图' })
const emit = defineEmits<{ close: [] }>()
const dialog = ref<HTMLDialogElement | null>(null)
onMounted(() => dialog.value?.showModal())
onBeforeUnmount(() => { if (dialog.value?.open) dialog.value.close() })
</script>

<template>
  <Teleport to="body">
    <dialog ref="dialog" class="comment-image-dialog" :aria-label="label" @cancel.prevent="emit('close')" @click.stop.self="emit('close')" @keydown.stop>
      <button type="button" aria-label="关闭原图" autofocus @click.stop="emit('close')"><i class="ri-close-line" aria-hidden="true" /></button>
      <img :src="src" :alt="label" />
    </dialog>
  </Teleport>
</template>

<style scoped>
.comment-image-dialog { position:fixed; inset:0; width:100vw; max-width:none; height:100dvh; max-height:none; margin:0; padding:var(--wao-space-4); border:0; background:transparent; }
.comment-image-dialog[open] { display:grid; place-items:center; }
.comment-image-dialog::backdrop { background:var(--wao-mask-bg); }
.comment-image-dialog img { max-width:100%; max-height:calc(100dvh - 2 * var(--wao-space-4)); object-fit:contain; }
.comment-image-dialog button { position:absolute; top:var(--wao-space-2); right:var(--wao-space-2); width:44px; height:44px; border:1px solid var(--wao-line-control); border-radius:var(--wao-radius-pill); background:var(--wao-bg-card); color:var(--wao-text); cursor:pointer; font-size:var(--wao-font-section); }
</style>
