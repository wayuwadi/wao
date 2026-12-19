<script setup lang="ts">
import type { PreviewRotation } from '@/utils/imagePreviewTransform'

defineProps<{ rotation: PreviewRotation }>()
const emit = defineEmits<{ rotate: [delta: number]; reset: [] }>()
</script>

<template>
  <div class="image-rotate-tools" role="group" aria-label="图片旋转操作">
    <button
      type="button"
      aria-label="向左旋转 90°"
      title="向左旋转 90° (L / Shift+R)"
      @click="emit('rotate', -90)"
    >
      <i class="ri-anticlockwise-2-line" aria-hidden="true" />
    </button>
    <button
      type="button"
      aria-label="向右旋转 90°"
      title="向右旋转 90° (R)"
      @click="emit('rotate', 90)"
    >
      <i class="ri-clockwise-2-line" aria-hidden="true" />
    </button>
    <button
      type="button"
      aria-label="重置旋转"
      title="重置旋转 (0)"
      :disabled="!rotation"
      @click="emit('reset')"
    >
      <i class="ri-refresh-line" aria-hidden="true" />
    </button>
  </div>
</template>

<style scoped>
.image-rotate-tools {
  position: absolute;
  bottom: max(var(--wao-space-2), env(safe-area-inset-bottom));
  left: 50%;
  transform: translateX(-50%);
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 4px;
  background: var(--wao-bg-card);
  color: var(--wao-text);
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-pill);
  box-shadow: var(--wao-shadow-pop);
  z-index: 1;
}
.image-rotate-tools button {
  display: inline-grid;
  place-items: center;
  width: 40px;
  height: 40px;
  padding: 0;
  border: 0;
  border-radius: var(--wao-radius-pill);
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: var(--wao-font-section);
  cursor: pointer;
}
.image-rotate-tools button:disabled {
  color: var(--wao-text-weak);
  opacity: 0.55;
  cursor: default;
}
.image-rotate-tools button:enabled:hover {
  color: var(--wao-primary-text);
  background: var(--wao-primary-soft);
}
.image-rotate-tools button:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: -2px;
}
@media (max-width: 420px), (pointer: coarse) {
  .image-rotate-tools button {
    width: 44px;
    height: 44px;
  }
}
</style>
