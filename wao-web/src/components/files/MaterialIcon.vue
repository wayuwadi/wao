<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { Material } from '@/utils/materials'
const props = defineProps<{ item: Material }>()
const broken = ref(false)
watch(
  () => props.item.thumb,
  () => (broken.value = false),
)
const formats: Record<string, string> = {
  document: 'ri-file-text-fill',
  sheet: 'ri-file-excel-2-fill',
  presentation: 'ri-file-ppt-2-fill',
  image: 'ri-image-2-fill',
  archive: 'ri-file-zip-fill',
  code: 'ri-code-box-fill',
  media: 'ri-file-video-fill',
  page: 'ri-earth-fill',
  link: 'ri-links-line',
  pdf: 'ri-file-pdf-2-fill',
}
const type = computed(() =>
  props.item.kind === 'file' && /\.pdf$/i.test(props.item.file.name) ? 'pdf' : props.item.category,
)
</script>
<template>
  <span class="art" :class="type">
    <img
      v-if="item.thumb && !broken"
      loading="lazy"
      decoding="async"
      :src="item.thumb"
      alt=""
      @error="broken = true"
    />
    <i v-else :class="formats[type] || 'ri-file-3-fill'" aria-hidden="true" />
  </span>
</template>
<style scoped>
.art {
  display: grid;
  place-items: center;
  flex: none;
  width: 36px;
  height: 36px;
  color: var(--wao-primary-text);
  background: color-mix(in srgb, currentColor 9%, var(--wao-bg-card));
  border-radius: var(--wao-radius-control);
  overflow: hidden;
  font-size: var(--wao-font-title);
}
.art.sheet,
.art.image {
  color: var(--wao-success-strong);
}
.art.pdf {
  color: var(--wao-danger-strong);
}
.art.presentation,
.art.archive {
  color: var(--wao-warning-strong);
}
.art.page,
.art.link {
  color: var(--wao-area-finance);
}
img {
  width: 100%;
  height: 100%;
  min-height: 0;
  object-fit: cover;
}
</style>
