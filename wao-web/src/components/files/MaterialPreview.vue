<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { materialBlob } from '@/utils/materialSearch'
import {
  loadChatDocumentPreview,
  chatFileKind,
  type ChatDocumentPreview,
} from '@/utils/chatFilePreview'
import type { Material } from '@/utils/materials'
import WaoButton from '@/components/ui/WaoButton.vue'
import FileReader from '@/components/reader/FileReader.vue'
import VideoPreviewPlayer from '@/components/files/VideoPreviewPlayer.vue'
import ImageRotateControls from '@/components/ui/ImageRotateControls.vue'
import { useImagePreviewRotation } from '@/composables/useImagePreviewRotation'
const Pdf = defineAsyncComponent(() => import('@/components/chat/ChatPdfPreview.vue'))
type Received = {
  kind: 'received'
  key: string
  name: string
  bytes: number
  url: string
  thumb?: undefined
  blob: Blob
}
const props = defineProps<{ item: Material | Received; expanded?: boolean; initialPage?: number }>()
const imageStage = ref<HTMLElement | null>(null)
const previewImageEl = ref<HTMLImageElement | null>(null)
const {
  rotation,
  syncFitScale,
  rotate,
  resetRotation,
  imageStyle,
} = useImagePreviewRotation({
  container: imageStage,
  image: previewImageEl,
  padX: 32,
  padY: 88,
})
watch(() => props.expanded, resetRotation)
const objectUrl = ref('')
function release() {
  if (objectUrl.value) URL.revokeObjectURL(objectUrl.value)
  objectUrl.value = ''
}
const doc = shallowRef<ChatDocumentPreview>()
const error = ref(''),
  loading = ref(false)
const kind = computed(() => {
  const item = props.item
  if (item.kind === 'private' || item.kind === 'received')
    return /\.(png|jpe?g|gif|webp|avif|bmp)$/i.test(item.name)
      ? 'photo'
      : chatFileKind(item.name, '')
  if (item.thumb) return 'image'
  if (item.kind === 'file') return chatFileKind(item.file.name, item.file.contentType || '')
  if (item.kind === 'chat') return chatFileKind(item.name, item.chat.contentType || '')
  return 'other'
})
const videoMediaType = computed(() => {
  const item = props.item
  if (item.kind === 'file') return item.file.contentType || ''
  if (item.kind === 'chat') return item.chat.contentType || ''
  return ''
})
const videoSource = computed<string | Blob | null>(() => {
  const item = props.item
  if (item.kind === 'received') return item.blob
  if (item.kind === 'chat') return item.url || null
  if (item.kind === 'file') return item.file.id ? `/api/files/${encodeURIComponent(item.file.id)}/stream` : null
  if (item.kind === 'private') return item.url ? `${item.url}/stream` : null
  return null
})
let request: AbortController | undefined
const imageFailed = ref(false)
const blocked = computed(() => kind.value !== 'video' && (props.item.bytes ?? 0) > 32 * 1024 * 1024)
async function load() {
  request?.abort()
  release()
  resetRotation()
  doc.value = undefined
  error.value = ''
  loading.value = imageFailed.value = false
  const item = props.item,
    format = kind.value
  if (format === 'image' || format === 'other' || format === 'video' || blocked.value) return
  const controller = new AbortController()
  request = controller
  loading.value = true
  try {
    const file = item.kind === 'received' ? item.blob : await materialBlob(item, controller.signal)
    if (!file) throw new Error('没有可读取的原件')
    controller.signal.throwIfAborted()
    if (file.size > 32 * 1024 * 1024) throw new Error('文件超过 32 MB，请下载查看')
    if (format === 'photo') {
      const mime = 'image/' + item.name.split('.').pop()!.toLowerCase().replace(/^jpg$/, 'jpeg')
      objectUrl.value = URL.createObjectURL(file.slice(0, file.size, mime))
      return
    }
    // Source HTML is text. Running a published page requires a separate, explicit action.
    const result = await loadChatDocumentPreview(file, format === 'html' ? 'text' : format)
    if (!controller.signal.aborted) doc.value = result
  } catch (e) {
    if (!controller.signal.aborted) error.value = e instanceof Error ? e.message : '读取失败'
  } finally {
    if (!controller.signal.aborted) loading.value = false
  }
}
watch(
  () => [props.item.key, props.item.url, props.item.kind === 'file' ? props.item.file : undefined],
  load,
  { immediate: true },
)
onBeforeUnmount(() => {
  request?.abort()
  release()
})
</script>
<template>
  <div class="material-preview" :class="{ expanded }" :aria-busy="loading">
    <p v-if="loading" role="status">正在读取…</p>
    <p v-else-if="error || imageFailed" role="alert">
      {{ error || '图片读取失败' }} <WaoButton @click="load">重试</WaoButton>
    </p>
    <VideoPreviewPlayer
      v-else-if="kind === 'video' && videoSource"
      :source="videoSource"
      :name="item.name"
      :media-type="videoMediaType"
      :compact="!expanded"
    />
    <template v-else-if="objectUrl || kind === 'image'">
      <div v-if="expanded" ref="imageStage" class="material-image-stage">
        <img
          ref="previewImageEl"
          :src="objectUrl || item.url"
          :alt="item.name"
          :data-rotation="rotation"
          :style="imageStyle"
          @load="syncFitScale"
          @error="imageFailed = true"
        />
        <ImageRotateControls :rotation="rotation" @rotate="rotate" @reset="resetRotation" />
      </div>
      <img
        v-else
        :src="objectUrl || item.thumb"
        :alt="item.name"
        @error="imageFailed = true"
      />
    </template>
    <Pdf v-else-if="doc?.kind === 'pdf'" :bytes="doc.bytes" :initial-page="initialPage" />
    <template v-else-if="doc && 'text' in doc">
      <small v-if="'truncated' in doc && doc.truncated">仅显示部分内容</small>
      <FileReader
        v-if="
          expanded && item.kind !== 'received' && (doc.kind === 'markdown' || doc.kind === 'text')
        "
        :name="item.name"
        :text="doc.text"
        :markdown="doc.kind === 'markdown'"
      />
      <pre v-else>{{ doc.text || '文件暂无内容' }}</pre>
    </template>
    <p v-else-if="item.kind === 'page' || item.kind === 'link'">
      <i class="ri-global-line" /> {{ item.url }}
    </p>
    <p v-else>{{ blocked ? '文件超过 32 MB，请下载查看' : '此格式请下载原件查看' }}</p>
  </div>
</template>
<style scoped>
.material-preview {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  min-height: 0;
  height: clamp(160px, 30vh, 320px);
  overflow: auto;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text);
  font-size: var(--wao-font-help);
}
.expanded {
  height: 100%;
  flex: 1;
}
p {
  margin: auto;
  padding: var(--wao-space-2);
  overflow-wrap: anywhere;
  color: var(--wao-text-3);
}
img {
  object-fit: contain;
  width: 100%;
  height: 100%;
}
.material-image-stage {
  position: relative;
  flex: 1;
  min-height: 0;
  display: grid;
  place-items: center;
  padding: var(--wao-space-2) var(--wao-space-2) 72px;
  overflow: hidden;
}
.material-image-stage img {
  width: auto;
  height: auto;
  max-width: 100%;
  max-height: 100%;
  min-width: 0;
  min-height: 0;
  object-fit: contain;
  transform-origin: center;
}
pre {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  padding: var(--wao-space-1);
  line-height: 1.65;
}
small {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
</style>
