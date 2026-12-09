<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'

withDefaults(defineProps<{ src: string; label?: string; downloadName?: string }>(), { label: '评论原图' })
const emit = defineEmits<{ close: [] }>()
const dialog = ref<HTMLDialogElement | null>(null)
const photo = ref<HTMLImageElement>()
const zoomWidth = ref(0)
function toggleZoom() {
  const image = photo.value
  if (image) zoomWidth.value = zoomWidth.value ? 0 : Math.max(image.naturalWidth, image.clientWidth * 2)
}
onMounted(() => dialog.value?.showModal())
onBeforeUnmount(() => { if (dialog.value?.open) dialog.value.close() })
</script>

<template>
  <Teleport to="body">
    <dialog ref="dialog" class="comment-image-dialog" :aria-label="label" @cancel.prevent="emit('close')" @click.stop.self="emit('close')" @keydown.stop>
      <div class="image-controls">
        <button type="button" aria-label="关闭原图" title="关闭原图" autofocus @click.stop="emit('close')"><i class="ri-close-line" aria-hidden="true" /></button>
        <button v-if="downloadName" type="button" :aria-label="zoomWidth ? '适应窗口' : '放大图片'" :title="zoomWidth ? '适应窗口' : '放大图片'" @click="toggleZoom"><i :class="zoomWidth ? 'ri-zoom-out-line' : 'ri-zoom-in-line'" /></button>
        <a v-if="downloadName" :href="src" :download="downloadName" aria-label="保存图片" title="保存图片"><i class="ri-download-2-line" /></a>
      </div>
      <img ref="photo" :src="src" :alt="label" :class="{ enlarged: zoomWidth, zoomable: downloadName }" :style="zoomWidth ? { width: zoomWidth + 'px' } : undefined" @click="downloadName && toggleZoom()" />
    </dialog>
  </Teleport>
</template>

<style scoped>
.comment-image-dialog { position:fixed; inset:0; width:100vw; max-width:none; height:100dvh; max-height:none; margin:0; padding:var(--wao-space-4); border:0; background:transparent; }
.comment-image-dialog[open] { display:flex; overflow:auto; }
.comment-image-dialog::backdrop { background:var(--wao-mask-bg); }
.comment-image-dialog img { margin:auto; max-width:100%; max-height:calc(100dvh - 2 * var(--wao-space-4)); object-fit:contain; flex:none; }
.comment-image-dialog img.zoomable { cursor:zoom-in; }
.comment-image-dialog img.enlarged { max-width:none; max-height:none; height:auto; cursor:zoom-out; }
.image-controls { position:fixed; z-index:1; top:var(--wao-space-2); right:var(--wao-space-2); display:flex; flex-direction:row-reverse; gap:var(--wao-space-2); }
.image-controls :is(button,a) { display:grid; place-items:center; width:44px; height:44px; border:1px solid var(--wao-line-control); border-radius:var(--wao-radius-pill); background:var(--wao-bg-card); color:var(--wao-text); cursor:pointer; font-size:var(--wao-font-section); }
</style>
