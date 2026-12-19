<script setup lang="ts">
import { computed, defineAsyncComponent, ref, watch } from 'vue'
import { chatFileExtension, chatFileKind } from '@/utils/chatFilePreview'
import { formatResourceBytes } from '@/utils/resourceLibrary'
import ChatMaterialButton from './ChatMaterialButton.vue'
import ChatFileDownload from './ChatFileDownload.vue'

const ChatFilePreview = defineAsyncComponent(() => import('./ChatFilePreview.vue'))
const props = defineProps<{ name: string; mediaType: string; source: File | string }>()
const open = ref(false)
const url = computed(() => typeof props.source === 'string' ? props.source : undefined)
const kind = computed(() => chatFileKind(props.name, props.mediaType))
const icon = computed(() => ({
  html: 'ri-html5-line', markdown: 'ri-markdown-line', pdf: 'ri-file-pdf-2-line', docx: 'ri-file-word-line',
  xlsx: 'ri-file-excel-line', pptx: 'ri-file-ppt-line', video: 'ri-film-line', text: 'ri-file-text-line', other: 'ri-file-line',
})[kind.value])
const meta = computed(() => {
  const type = chatFileExtension(props.name).toUpperCase() || '文件'
  return typeof props.source === 'string' ? type : type + ' · ' + formatResourceBytes(props.source.size)
})
watch(() => props.source, () => { open.value = false })
</script>

<template>
  <div class="chat-file">
    <button type="button" class="chat-file-main" :aria-label="'预览 ' + name" @click="open = true">
      <i :class="icon" aria-hidden="true" />
      <span class="chat-file-info">
        <span class="chat-file-name" :title="name">{{ name }}</span>
        <small>{{ meta }}{{ kind === 'html' ? ' · 查看网页' : kind === 'video' ? ' · 播放视频' : '' }}</small>
      </span>
    </button>
    <ChatMaterialButton v-if="url" class="chat-file-download" :url="url" />
    <ChatFileDownload v-if="url" :url="url" :name="name" class="chat-file-download" title="下载" v-slot="{ saving }">
      <i :class="saving ? 'ri-loader-4-line' : 'ri-download-2-line'" aria-hidden="true" />
    </ChatFileDownload>
  </div>
  <ChatFilePreview v-if="open" :name="name" :source="source" :kind="kind" :media-type="mediaType" @close="open = false" />
</template>

<style scoped>
.chat-file {
  display: flex;
  align-items: stretch;
  width: min(100%, 19rem);
  min-width: 0;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
}
.chat-file + .chat-file { margin-top: var(--wao-space-1); }
.chat-file-main, .chat-file-download {
  border: 0;
  background: transparent;
  color: inherit;
  min-height: 44px;
}
.chat-file-main {
  flex: 1;
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  min-width: 0;
  padding: var(--wao-space-1);
  text-align: start;
  cursor: pointer;
}
.chat-file-main > i { color: var(--wao-primary-text); font-size: var(--wao-font-title); flex-shrink: 0; }
.chat-file-info { display: grid; min-width: 0; }
.chat-file-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
.chat-file-info small { color: var(--wao-text-3); font-size: var(--wao-font-caption); }
.chat-file-download {
  display: grid;
  place-items: center;
  width: 44px;
  flex-shrink: 0;
  color: var(--wao-primary-text);
  text-decoration: none;
  cursor: pointer;
}
.chat-file-main:hover, .chat-file-download:hover { background: var(--wao-primary-soft); }
</style>
