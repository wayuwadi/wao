<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { fetchFilePreview, fetchTextAsset } from '@/api/board'
import FileReader from '@/components/reader/FileReader.vue'
import type { Anchor } from '@/components/reader/fileText'
import { copyOriginalImage } from '@/utils/imageClipboard'
import { loadChatDocumentPreview } from '@/utils/chatFilePreview'
import VideoPreviewPlayer from '@/components/files/VideoPreviewPlayer.vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import ImageRotateControls from '@/components/ui/ImageRotateControls.vue'
import { useImagePreviewRotation } from '@/composables/useImagePreviewRotation'

export type AssetPreview = {
  kind: 'markdown' | 'image' | 'html' | 'text' | 'video'
  originalName?: string
  anchor?: Anchor
  name: string
  id?: string
  url?: string
  downloadUrl?: string
  mediaType?: string
  sourceType?: string
}

const props = defineProps<{ asset: AssetPreview }>()
const emit = defineEmits<{ close: [] }>()
const loading = ref(false)
const error = ref('')
const markdown = ref('')
const mediaVersion = ref(0)
const truncated = ref(false)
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
const htmlSandbox = computed(() => props.asset.sourceType === 'MANUAL_UPLOAD'
  ? 'allow-scripts allow-same-origin allow-forms allow-modals allow-popups'
  : 'allow-scripts allow-modals allow-popups')
const mediaUrl = computed(() => {
  const raw = props.asset.url || (props.asset.kind === 'video' && props.asset.id ? `/api/files/${encodeURIComponent(props.asset.id)}/stream` : '')
  if (!raw) return ''
  try {
    const url = new URL(raw, window.location.origin)
    if (url.protocol === 'http:' || url.protocol === 'https:') return url.href
    if (props.asset.kind === 'image' && /^data:image\//i.test(raw)) return raw
  } catch { /* Invalid addresses are shown as a recoverable preview error. */ }
  return ''
})
const kindLabel = computed(() => {
  switch (props.asset.kind) {
    case 'markdown': return 'Markdown'
    case 'image': return '图片'
    case 'html': return '网页'
    case 'video': return '视频'
    default: return '文本'
  }
})
const metaSummary = computed(() => {
  const parts = [kindLabel.value]
  if (props.asset.mediaType) parts.push(props.asset.mediaType)
  if (props.asset.originalName && props.asset.originalName !== props.asset.name) {
    parts.push(props.asset.originalName)
  }
  return parts.join(' · ')
})
const downloadHref = computed(() => {
  if (props.asset.downloadUrl) return props.asset.downloadUrl
  if (props.asset.id) return `/api/files/${encodeURIComponent(props.asset.id)}/download`
  return ''
})
const copying = ref(false)
const copyStatus = ref('')
async function copyImage() {
  if (copying.value || !mediaUrl.value) return
  const version = mediaVersion.value
  copying.value = true
  copyStatus.value = ''
  try {
    await copyOriginalImage(mediaUrl.value)
    if (version === mediaVersion.value) copyStatus.value = '图片已复制'
  } catch (cause) {
    if (version === mediaVersion.value) copyStatus.value = cause instanceof Error ? cause.message : '图片复制失败，请重试'
  } finally {
    copying.value = false
  }
}
let request: AbortController | undefined
let generation = 0
let disposed = false

function stopRequest() {
  generation++
  request?.abort()
  request = undefined
}
function close() {
  stopRequest()
  emit('close')
}
async function load() {
  stopRequest()
  const current = generation
  error.value = ''
  markdown.value = ''
  loading.value = false
  mediaVersion.value++
  copyStatus.value = ''
  truncated.value = false
  resetRotation()
  if (props.asset.kind !== 'markdown' && props.asset.kind !== 'text') {
    if (!mediaUrl.value) error.value = '没有可预览的地址，请刷新资源列表后重试。'
    else if (props.asset.kind !== 'video') loading.value = true
    return
  }
  if (!props.asset.id) {
    error.value = '缺少文件信息，请刷新资源列表后重试。'
    return
  }
  const controller = new AbortController()
  request = controller
  loading.value = true
  try {
    if (props.asset.kind === 'text') {
      const blob = await fetchTextAsset(props.asset.id, controller.signal)
      const preview = await loadChatDocumentPreview(blob,'text')
      if (disposed || current !== generation || preview.kind !== 'text') return
      markdown.value = preview.text
      truncated.value = preview.truncated
      return
    }
    const result = await fetchFilePreview(props.asset.id, { signal: controller.signal })
    if (disposed || current !== generation) return
    markdown.value = result.content
  } catch (cause) {
    if (disposed || current !== generation || controller.signal.aborted) return
    error.value = cause instanceof Error ? cause.message : '文件预览失败，请重试。'
  } finally {
    if (!disposed && current === generation) {
      loading.value = false
      request = undefined
    }
  }
}
function isCurrentMedia(event: Event) {
  return !disposed && (event.currentTarget as HTMLElement | null)?.dataset.previewVersion === String(mediaVersion.value)
}
function mediaLoaded(event: Event) {
  if (!isCurrentMedia(event)) return
  loading.value = false
  void nextTick(syncFitScale)
}
function mediaFailed(event: Event) {
  if (!isCurrentMedia(event)) return
  loading.value = false
  error.value = props.asset.kind === 'image'
    ? '图片未能加载，请检查网络或刷新资源列表后重试。'
    : '网页未能加载，请检查网络后重试。'
}
function onKeydown(event: KeyboardEvent) {
  if (props.asset.kind !== 'image' || !mediaUrl.value || loading.value || error.value) return
  if (event.isComposing || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return
  const dialog = imageStage.value?.closest('[role="dialog"]')
  if (!dialog || (document.activeElement && !dialog.contains(document.activeElement))) return
  if (event.target instanceof Element && event.target.closest('input, textarea, select, summary, [role="menu"]')) return
  if (event.key === 'r' || event.key === 'R') {
    rotate(event.shiftKey ? -90 : 90)
  } else if ((event.key === 'l' || event.key === 'L') && !event.shiftKey) {
    rotate(-90)
  } else if (event.key === '[') {
    rotate(-90)
  } else if (event.key === ']') {
    rotate(90)
  } else if (event.key === '0' && !event.shiftKey) {
    resetRotation()
  } else {
    return
  }
  event.preventDefault()
}
watch(() => [props.asset.kind, props.asset.id, props.asset.url, props.asset.sourceType], load, { immediate: true })
onMounted(() => {
  window.addEventListener('keydown', onKeydown)
})
onBeforeUnmount(() => {
  disposed = true
  window.removeEventListener('keydown', onKeydown)
  stopRequest()
})
</script>

<template>
  <SettingsDialogShell
    :title="`预览 ${asset.name}`"
    :title-max-lines="2"
    width="1080px"
    height="min(780px, calc(100dvh - 48px))"
    appearance="compact"
    icon="ri-eye-line"
    @close="close"
  >
    <div class="preview-content" :aria-busy="loading">
      <div class="preview-meta">
        <span class="preview-meta-text">{{ metaSummary }}</span>
      </div>
      <details v-if="asset.name.length > 32" :key="asset.name" class="preview-full-name">
        <summary tabindex="0">完整名称</summary>
        <p>{{ asset.name }}</p>
      </details>
      <div v-if="loading" class="preview-state" role="status">
        <i class="ri-loader-4-line" aria-hidden="true"></i>
        {{ asset.kind === 'image' ? '正在加载图片…' : asset.kind === 'html' ? '正在打开网页…' : '正在读取文件…' }}
      </div>
      <div v-if="error" class="preview-state error" role="alert">
        <i class="ri-error-warning-line" aria-hidden="true"></i><span>{{ error }}</span>
        <WaoButton @click="load"><i class="ri-refresh-line" aria-hidden="true"></i>重试</WaoButton>
      </div>
      <template v-else-if="(asset.kind === 'markdown' || asset.kind === 'text') && !loading">
        <small v-if="truncated">仅显示前 2 MB，可下载查看原文件。</small>
        <FileReader v-if="markdown" :name="asset.originalName || asset.name" :text="markdown" :markdown="asset.kind==='markdown'" links
          :anchor="asset.anchor" :source="{asset:asset.id}" />
        <div v-else class="preview-state" role="status">这个文件还没有内容。</div>
      </template>
      <VideoPreviewPlayer
        v-else-if="asset.kind === 'video' && mediaUrl"
        :source="mediaUrl"
        :name="asset.originalName || asset.name"
        :media-type="asset.mediaType"
      >
        <template #fallback-actions>
          <a v-if="downloadHref" class="video-download-link" :href="downloadHref" :download="asset.originalName || asset.name">
            <i class="ri-download-2-line" aria-hidden="true" />下载原文件
          </a>
        </template>
      </VideoPreviewPlayer>
      <div
        v-else-if="asset.kind === 'image' && mediaUrl"
        v-show="!loading && !error"
        ref="imageStage"
        class="image-preview"
        :class="{ rotated: rotation !== 0 }"
      >
        <img
          ref="previewImageEl"
          :key="mediaVersion"
          :data-preview-version="mediaVersion"
          :data-rotation="rotation"
          :src="mediaUrl"
          :alt="asset.name"
          :style="imageStyle"
          decoding="async"
          @load="mediaLoaded"
          @error="mediaFailed"
        />
        <ImageRotateControls
          v-if="!loading && !error"
          :rotation="rotation"
          @rotate="rotate"
          @reset="resetRotation"
        />
      </div>
      <iframe
        v-else-if="asset.kind === 'html' && mediaUrl"
        v-show="!loading && !error"
        :key="mediaVersion"
        :data-preview-version="mediaVersion"
        class="html-preview"
        :src="mediaUrl"
        :title="asset.name"
        :sandbox="htmlSandbox"
        tabindex="0"
        @load="mediaLoaded"
        @error="mediaFailed"
      ></iframe>
    </div>
    <template v-if="asset.kind === 'image' && mediaUrl && !loading && !error" #footer>
      <div class="image-actions">
        <span v-if="copyStatus" role="status">{{ copyStatus }}</span>
        <a v-if="downloadHref" class="video-download-link" :href="downloadHref" :download="asset.originalName || asset.name">
          <i class="ri-download-2-line" aria-hidden="true" />下载原文件
        </a>
        <WaoButton variant="primary" :loading="copying" @click="copyImage"><i v-if="!copying" class="ri-file-copy-line" aria-hidden="true" />复制图片</WaoButton>
      </div>
    </template>
    <template v-else-if="asset.kind === 'video' && downloadHref" #footer>
      <div class="image-actions">
        <a class="video-download-link" :href="downloadHref" :download="asset.originalName || asset.name">
          <i class="ri-download-2-line" aria-hidden="true" />下载原文件
        </a>
      </div>
    </template>
  </SettingsDialogShell>
</template>

<style scoped>
.preview-meta {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  padding: var(--wao-space-1) var(--wao-space-3);
  border-bottom: 1px solid var(--wao-divider);
  background: var(--wao-bg-sub);
}
.preview-meta-text {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.preview-full-name { flex-shrink: 0; padding: 0 var(--wao-space-3); overflow-wrap: anywhere; }
.preview-full-name summary { min-height: 40px; align-content: center; cursor: pointer; color: var(--wao-text-2); font-size: var(--wao-font-help); }
.preview-full-name summary:focus-visible { outline: 2px solid var(--wao-primary); outline-offset: -2px; }
.preview-full-name p { margin: 0 0 var(--wao-space-2); user-select: text; color: var(--wao-text); font-size: var(--wao-font-help); }
.preview-content {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: auto;
  background: var(--wao-bg-card);
}
.preview-state {
  flex: 1;
  padding: var(--wao-space-4);
  display: grid;
  place-content: center;
  justify-items: center;
  gap: var(--wao-space-1);
  color: var(--wao-text-2);
  overflow-wrap: anywhere;
  text-align: center;
}
.preview-state.error { color: var(--wao-danger-strong); }
.image-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: var(--wao-space-1); }
.image-actions span { font-size: var(--wao-font-help); color: var(--wao-text-2); overflow-wrap: anywhere; margin-right: auto; }
.image-preview {
  position: relative;
  flex: 1;
  min-height: 0;
  padding: var(--wao-space-3) var(--wao-space-3) 72px;
  display: grid;
  place-items: center;
  background: var(--wao-bg-sub);
  overflow: hidden;
}
.image-preview img { max-width: 100%; max-height: 100%; min-width: 0; min-height: 0; object-fit: contain; transform-origin: center; }
.html-preview { flex: 1; min-height: 0; width: 100%; border: 0; background: var(--wao-bg-card); }
.video-download-link {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--wao-space-1);
  min-height: var(--wao-control-height);
  padding: 0 var(--wao-space-2);
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  text-decoration: none;
  font-size: var(--wao-font-body);
}
.video-download-link:hover,
.video-download-link:focus-visible {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.video-download-link:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}
</style>
