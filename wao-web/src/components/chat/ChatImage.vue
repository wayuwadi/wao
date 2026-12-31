<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useConversations } from '@/stores/conversations'
import { isChatEmoji, emojiLabel } from '@/utils/chatEmoji'
import { parseChatFileUrl } from '@/utils/chatImage'

const props = defineProps<{ source: File | string; name: string }>()
const emit = defineEmits<{ load: []; preview: [source: string | File] }>()
const store = useConversations()
const label = computed(() => isChatEmoji(props.name) ? emojiLabel(props.name) : props.name)
const fileSrc = ref('')
const failed = ref(false)
const loaded = ref(false)
const imgRef = ref<HTMLImageElement | null>(null)
const sticker = computed(() => isChatEmoji(props.name))
const cachedRemote = computed(() =>
  typeof props.source === 'string' &&
  Boolean(parseChatFileUrl(props.source)) &&
  store.chatImageCacheEnabled(),
)
const src = computed(() => {
  if (typeof props.source !== 'string') return fileSrc.value
  return cachedRemote.value ? store.resolveChatImage(props.source) : props.source
})
const downloadHref = computed(() => (typeof props.source === 'string' ? props.source : fileSrc.value))
function onLoad() {
  loaded.value = true
  emit('load')
}
watch(() => props.source, (source, _, cleanup) => {
  failed.value = false
  loaded.value = false
  if (typeof source === 'string') {
    fileSrc.value = ''
    if (parseChatFileUrl(source)) {
      store.pinChatImage(source)
      cleanup(() => store.unpinChatImage(source))
    }
  } else {
    const url = URL.createObjectURL(source)
    fileSrc.value = url
    cleanup(() => URL.revokeObjectURL(url))
  }
}, { immediate: true })
watch(src, async (next) => {
  if (!next) {
    loaded.value = false
    return
  }
  loaded.value = false
  await nextTick()
  if (imgRef.value?.complete && imgRef.value.naturalWidth > 0 && !loaded.value) {
    loaded.value = true
    emit('load')
  }
}, { immediate: true })
</script>

<template>
  <a v-if="failed" :href="downloadHref" :download="name">图片加载失败，下载查看</a>
  <span v-else-if="!src" class="im-image-loading" role="status" :aria-label="'正在读取图片 ' + label" />
  <button
    v-else
    type="button"
    class="im-image-open"
    :class="{ 'is-loading': !loaded && !sticker }"
    :aria-label="'查看原图 ' + label"
    @click="emit('preview', source)"
  >
    <img ref="imgRef" :src="src" :data-original-src="typeof props.source === 'string' ? props.source : undefined" :alt="label" :class="{ 'im-sticker-image': sticker }" decoding="async" @load="onLoad" @error="failed = true" />
  </button>
</template>
