<script setup lang="ts">
import { ref, watch } from 'vue'
import CommentImageDialog from '@/components/task/CommentImageDialog.vue'

const props = defineProps<{ source: File | string; name: string }>()
defineEmits<{ load: [] }>()
const src = ref('')
const open = ref(false)
watch(() => props.source, (source, _, cleanup) => {
  open.value = false
  if (typeof source === 'string') {
    src.value = source
  } else {
    const url = URL.createObjectURL(source)
    src.value = url
    cleanup(() => URL.revokeObjectURL(url))
  }
}, { immediate: true })
</script>

<template>
  <button type="button" class="im-image-open" :aria-label="'查看原图 ' + name" @click="open = true">
    <img :src="src" :alt="name" loading="lazy" @load="$emit('load')" />
  </button>
  <CommentImageDialog v-if="open" :src="src" :label="name" @close="open = false" />
</template>
