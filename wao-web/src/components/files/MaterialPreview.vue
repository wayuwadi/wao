<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { readMaterial } from '@/api/materials'
import { fetchTextAsset } from '@/api/board'
import { readConversationFile } from '@/api/conversations'
import {
  loadChatDocumentPreview,
  chatFileKind,
  type ChatDocumentPreview,
} from '@/utils/chatFilePreview'
import type { Material } from '@/utils/materials'
import WaoButton from '@/components/ui/WaoButton.vue'
import FileReader from '@/components/reader/FileReader.vue'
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
const props = defineProps<{ item: Material | Received; expanded?: boolean }>()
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
  if (item.kind === 'chat') return chatFileKind(item.name, item.chat.contentType)
  return 'other'
})
let request: AbortController | undefined
const imageFailed = ref(false)
const blocked = computed(() => (props.item.bytes ?? 0) > 32 * 1024 * 1024)
async function load() {
  request?.abort()
  release()
  doc.value = undefined
  error.value = ''
  loading.value = imageFailed.value = false
  const item = props.item,
    format = kind.value
  if (format === 'image' || format === 'other' || blocked.value) return
  const controller = new AbortController()
  request = controller
  loading.value = true
  try {
    const file =
      item.kind === 'received'
        ? item.blob
        : item.kind === 'private'
          ? await readMaterial(item.url, item.personal.byteSize, controller.signal)
          : item.kind === 'file' && item.file.id
            ? await fetchTextAsset(item.file.id, controller.signal)
            : item.kind === 'chat'
              ? await readConversationFile(item.url, controller.signal)
              : null
    if (!file) throw new Error('没有可读取的原件')
    controller.signal.throwIfAborted()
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
    <img
      v-else-if="objectUrl || kind === 'image'"
      :src="objectUrl || (expanded ? item.url : item.thumb)"
      :alt="item.name"
      @error="imageFailed = true"
    />
    <Pdf v-else-if="doc?.kind === 'pdf'" :bytes="doc.bytes" />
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
