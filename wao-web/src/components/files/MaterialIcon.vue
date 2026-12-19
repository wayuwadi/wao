<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useSessionStore } from '@/stores/session'
import type { Material } from '@/utils/materials'
import { evictCachedThumb, peekCachedThumb, resolveThumbUrl } from '@/utils/resourceThumbCache'

const props = defineProps<{ item: Material }>()
const session = useSessionStore()
const broken = ref(false)
const resolvedSrc = ref<string | null>(null)
let loadSeq = 0

watch(
  [() => props.item.thumb, () => session.readOwner],
  ([thumb, owner]) => {
    const seq = ++loadSeq
    broken.value = false
    if (!thumb) {
      resolvedSrc.value = null
      return
    }
    const immediate = peekCachedThumb(owner, thumb)
    if (immediate) {
      resolvedSrc.value = immediate
      return
    }
    resolvedSrc.value = null
    void resolveThumbUrl(owner, thumb, 'high').then((nextSrc) => {
      if (seq !== loadSeq) return
      if (nextSrc) {
        resolvedSrc.value = nextSrc
      } else {
        broken.value = true
      }
    })
  },
  { immediate: true },
)

function onImageError() {
  if (props.item.thumb && resolvedSrc.value?.startsWith('blob:')) {
    evictCachedThumb(session.readOwner, props.item.thumb)
  }
  broken.value = true
}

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
const type = computed(() => (/\.pdf$/i.test(props.item.name) ? 'pdf' : props.item.category))
</script>
<template>
  <span class="art" :class="[type, { 'is-loading': !!item.thumb && !resolvedSrc && !broken }]">
    <img
      v-if="item.thumb && resolvedSrc && !broken"
      decoding="async"
      :src="resolvedSrc"
      alt=""
      @error="onImageError"
    />
    <span v-else-if="item.thumb && !broken" class="thumb-placeholder" aria-hidden="true" />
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
.thumb-placeholder {
  width: 100%;
  height: 100%;
  background: var(--wao-bg-sub);
}
</style>
