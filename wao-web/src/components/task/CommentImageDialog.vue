<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useImagePreviewRotation } from '@/composables/useImagePreviewRotation'
import { buildPreviewTransform } from '@/utils/imagePreviewTransform'

const props = withDefaults(defineProps<{ src: string; label?: string; downloadName?: string }>(), { label: '评论原图' })
const emit = defineEmits<{ close: [] }>()
const dialog = ref<HTMLDialogElement | null>(null)
const photo = ref<HTMLImageElement>()
const zoomWidth = ref(0)
const { rotation, fitScale, syncFitScale, rotate, resetRotation } = useImagePreviewRotation({
  container: dialog,
  image: photo,
  padX: 64,
  padY: 64,
})
const imageStyle = computed(() => {
  const transform = buildPreviewTransform({
    fitScale: zoomWidth.value ? 1 : fitScale.value,
    rotation: rotation.value,
  })
  return {
    ...(zoomWidth.value ? { width: zoomWidth.value + 'px' } : {}),
    ...(transform ? { transform } : {}),
  }
})
function toggleZoom() {
  const image = photo.value
  if (image) zoomWidth.value = zoomWidth.value ? 0 : Math.max(image.naturalWidth, image.clientWidth * 2)
}
function resetView() {
  zoomWidth.value = 0
  resetRotation()
}
function keydown(event: KeyboardEvent) {
  if (event.isComposing || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return
  if (event.key === 'r' || event.key === 'R') {
    rotate(event.shiftKey ? -90 : 90)
  } else if ((event.key === 'l' || event.key === 'L') && !event.shiftKey) {
    rotate(-90)
  } else if (event.key === '[') {
    rotate(-90)
  } else if (event.key === ']') {
    rotate(90)
  } else if (event.key === '0' && !event.shiftKey) {
    resetView()
  } else {
    return
  }
  event.preventDefault()
}
watch(() => props.src, resetView)
onMounted(() => dialog.value?.showModal())
onBeforeUnmount(() => { if (dialog.value?.open) dialog.value.close() })
</script>

<template>
  <Teleport to="body">
    <dialog ref="dialog" class="comment-image-dialog" :class="{ rotated: rotation !== 0 && !zoomWidth }" :aria-label="label" @cancel.prevent="emit('close')" @click.stop.self="emit('close')" @keydown.stop="keydown">
      <div class="image-controls">
        <button type="button" aria-label="关闭原图" title="关闭原图" autofocus @click.stop="emit('close')"><i class="ri-close-line" aria-hidden="true" /></button>
        <button v-if="downloadName" type="button" :aria-label="zoomWidth ? '适应窗口' : '放大图片'" :title="zoomWidth ? '适应窗口' : '放大图片'" @click="toggleZoom"><i :class="zoomWidth ? 'ri-zoom-out-line' : 'ri-zoom-in-line'" /></button>
        <a v-if="downloadName" :href="src" :download="downloadName" aria-label="保存图片" title="保存图片"><i class="ri-download-2-line" /></a>
        <button type="button" aria-label="向右旋转 90°" title="向右旋转 90° (R)" @click="rotate(90)"><i class="ri-clockwise-2-line" aria-hidden="true" /></button>
        <button type="button" aria-label="向左旋转 90°" title="向左旋转 90° (L / Shift+R)" @click="rotate(-90)"><i class="ri-anticlockwise-2-line" aria-hidden="true" /></button>
        <button type="button" aria-label="重置旋转" title="重置旋转 (0)" :disabled="!rotation && !zoomWidth" @click="resetView"><i class="ri-refresh-line" aria-hidden="true" /></button>
      </div>
      <img ref="photo" :src="src" :alt="label" :data-rotation="rotation" :class="{ enlarged: zoomWidth, zoomable: downloadName }" :style="imageStyle" @load="syncFitScale" @click="downloadName && toggleZoom()" />
    </dialog>
  </Teleport>
</template>

<style scoped>
.comment-image-dialog { position:fixed; inset:0; width:100vw; max-width:none; height:100dvh; max-height:none; margin:0; padding:var(--wao-space-4); border:0; background:transparent; }
.comment-image-dialog[open] { display:flex; overflow:auto; }
.comment-image-dialog.rotated { overflow:hidden; }
.comment-image-dialog::backdrop { background:var(--wao-mask-bg); }
.comment-image-dialog img { margin:auto; max-width:100%; max-height:calc(100dvh - 2 * var(--wao-space-4)); object-fit:contain; flex:none; transform-origin:center; }
.comment-image-dialog img.zoomable { cursor:zoom-in; }
.comment-image-dialog img.enlarged { max-width:none; max-height:none; height:auto; cursor:zoom-out; }
.image-controls { position:fixed; z-index:1; top:var(--wao-space-2); right:var(--wao-space-2); display:flex; flex-direction:row-reverse; gap:var(--wao-space-2); }
.image-controls :is(button,a) { display:grid; place-items:center; width:44px; height:44px; border:1px solid var(--wao-line-control); border-radius:var(--wao-radius-pill); background:var(--wao-bg-card); color:var(--wao-text); cursor:pointer; font-size:var(--wao-font-section); }
.image-controls button:disabled { color:var(--wao-text-weak); opacity:.55; cursor:default; }
.image-controls :is(button:enabled,a):hover { color:var(--wao-primary-text); background:var(--wao-primary-soft); }
.image-controls :is(button,a):focus-visible { outline:2px solid var(--wao-primary); outline-offset:2px; }
</style>
