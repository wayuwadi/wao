<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, ref, watch } from 'vue'
import { readConversationFile } from '@/api/conversations'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import FileReader from '@/components/reader/FileReader.vue'
import VideoPreviewPlayer from '@/components/files/VideoPreviewPlayer.vue'
import { chatFileKind, loadChatDocumentPreview, type ChatDocumentPreview } from '@/utils/chatFilePreview'
import { formatResourceBytes } from '@/utils/resourceLibrary'
import ChatHtmlPreview from './ChatHtmlPreview.vue'
import ChatFileDownload from './ChatFileDownload.vue'

const ChatPdfPreview = defineAsyncComponent(() => import('./ChatPdfPreview.vue'))
const props = defineProps<{
  name: string
  dialogTitle?: string
  stripPrefix?: string
  kind: ReturnType<typeof chatFileKind>
  source: File | string
  mediaType?: string
}>()
defineEmits<{ close: [] }>()

function stripSnapshotPrefix(text: string, prefix?: string): string {
  const trimmed = prefix?.trim()
  if (!trimmed) return text
  for (const sep of ['\n\n', '\r\n\r\n']) {
    const head = trimmed + sep
    if (text.startsWith(head)) return text.slice(head.length)
  }
  return text
}
const content = ref<ChatDocumentPreview>()
const loading = ref(false)
const expanded = ref(false)
const error = ref('')
const size = ref<number>()
const url = computed(() => typeof props.source === 'string' ? props.source : undefined)
let request: AbortController | undefined

async function load() {
  request?.abort()
  expanded.value = false
  content.value = undefined
  size.value = typeof props.source === 'string' ? undefined : props.source.size
  error.value = ''
  loading.value = false
  if (props.kind === 'other' || props.kind === 'video') return
  const controller = new AbortController()
  request = controller
  loading.value = true
  try {
    const file = typeof props.source === 'string'
      ? await readConversationFile(props.source, controller.signal)
      : props.source
    controller.signal.throwIfAborted()
    size.value = file.size
    const rendered = await loadChatDocumentPreview(file, props.kind)
    if (!controller.signal.aborted) {
      content.value = rendered.kind === 'text' && props.stripPrefix
        ? { ...rendered, text: stripSnapshotPrefix(rendered.text, props.stripPrefix) }
        : rendered
    }
  } catch (cause) {
    if (!controller.signal.aborted) {
      error.value = cause instanceof Error ? cause.message : '文件预览失败，请重试。'
    }
  } finally {
    if (request === controller) loading.value = false
  }
}
watch([() => props.source, () => props.kind], load, { immediate: true })
onBeforeUnmount(() => request?.abort())
</script>

<template>
  <SettingsDialogShell :title="dialogTitle || name" :title-max-lines="2" :width="expanded ? '100%' : '980px'" :height="expanded ? '100%' : undefined" appearance="compact" @close="$emit('close')">
    <div class="attachment-preview" :aria-busy="loading">
      <div v-if="loading" class="preview-state" role="status">正在读取文件…</div>
      <div v-else-if="error" class="preview-state" role="alert">
        <span>{{ error }}</span>
        <WaoButton @click="load">重试</WaoButton>
      </div>
      <div v-else-if="kind === 'other'" class="preview-state">
        <i class="ri-file-line" aria-hidden="true" />
        <span>{{ url ? '此格式可下载后打开。' : '此格式将在发送后提供原文件下载。' }}</span>
      </div>
      <VideoPreviewPlayer v-else-if="kind === 'video'" :source="source" :name="name" :media-type="mediaType">
        <template #fallback-actions>
          <ChatFileDownload v-if="url" :url="url" :name="name" class="preview-download" v-slot="{ saving }">
            <i class="ri-download-2-line" aria-hidden="true" /> {{ saving ? '正在下载…' : '下载原文件' }}
          </ChatFileDownload>
        </template>
      </VideoPreviewPlayer>
      <ChatHtmlPreview v-else-if="content?.kind === 'html'" :source="content.text" :name="name" v-model:expanded="expanded" />
      <ChatPdfPreview v-else-if="content?.kind === 'pdf'" :bytes="content.bytes" />
      <template v-else-if="content">
        <p v-if="content.kind === 'docx' || content.kind === 'xlsx' || content.kind === 'pptx'" class="preview-note">
          内容预览，完整排版请查看原文件。
        </p>
        <p v-if="content.truncated" class="preview-note" role="status">已显示部分内容，可下载原文件查看完整内容。</p>
        <p v-if="!content.text.trim()" class="preview-state">文件暂无可显示的内容。</p>
        <FileReader v-else-if="content.kind === 'markdown' || content.kind === 'text'" :text="content.text" :name="name" :markdown="content.kind==='markdown'" />
        <pre v-else class="preview-document preview-text">{{ content.text }}</pre>
      </template>
    </div>
    <template #footer>
      <slot name="actions" />
      <span v-if="size !== undefined" class="preview-size">{{ formatResourceBytes(size) }}</span>
      <ChatFileDownload v-if="url" :url="url" :name="name" class="preview-download" v-slot="{ saving }">
        <i class="ri-download-2-line" aria-hidden="true" /> {{ saving ? '正在下载…' : '下载原文件' }}
      </ChatFileDownload>
    </template>
  </SettingsDialogShell>
</template>

<style scoped>
.attachment-preview { flex: 1; min-height: 0; display: flex; flex-direction: column; overflow: auto; }
.preview-state {
  flex: 1;
  display: grid;
  place-content: center;
  justify-items: center;
  gap: var(--wao-space-1);
  padding: var(--wao-space-2);
  text-align: center;
  color: var(--wao-text-3);
}
.preview-state > i { font-size: var(--wao-font-title); }
.preview-note, .preview-size { color: var(--wao-text-3); font-size: var(--wao-font-help); }
.preview-note { margin: 0; padding: var(--wao-space-1) var(--wao-space-2); background: var(--wao-bg-sub); }
.preview-document {
  margin: 0;
  padding: var(--wao-space-3);
  user-select: text;
  overflow-wrap: anywhere;
}
.preview-text { white-space: pre-wrap; line-height: var(--wao-line-body); }
.preview-document :deep(pre) { overflow: auto; }
.preview-document :deep(table) { display: block; overflow: auto; }
.preview-download {
  display: inline-flex;
  align-items: center;
  gap: var(--wao-space-1);
  min-height: 44px;
  padding: 0 var(--wao-space-1);
  color: var(--wao-primary-text);
  background: transparent;
  border: 0;
  cursor: pointer;
}
</style>
