<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import { videoMimeType } from '@/utils/chatFilePreview'

const props = defineProps<{
  source: string | Blob
  name: string
  mediaType?: string
  compact?: boolean
}>()

const videoEl = ref<HTMLVideoElement | null>(null)
const videoSrc = ref('')
const errorMessage = ref('')
const playerKey = ref(0)
let objectUrl = ''
let disposed = false

function resolveRemoteUrl(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return trimmed
  try {
    const parsed = new URL(trimmed, window.location.origin)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.href
  } catch {
    return ''
  }
  return ''
}

function revokeObjectUrl() {
  if (!objectUrl) return
  URL.revokeObjectURL(objectUrl)
  objectUrl = ''
}

function releaseVideoElement() {
  const el = videoEl.value
  if (!el) return
  try {
    el.pause()
    el.removeAttribute('src')
    el.load()
  } catch {
    // 兼容非完整媒体实现的测试环境（如 jsdom）。
  }
}

function release() {
  releaseVideoElement()
  revokeObjectUrl()
  videoSrc.value = ''
}

function setup() {
  release()
  errorMessage.value = ''
  playerKey.value++
  if (typeof props.source === 'string') {
    const resolved = resolveRemoteUrl(props.source)
    if (!resolved) {
      errorMessage.value = '视频地址无效，请刷新后重试。'
      return
    }
    videoSrc.value = resolved
    return
  }
  const sourceMime = props.source.type.split(';', 1)[0]?.trim().toLowerCase() ?? ''
  const blob =
    !sourceMime || sourceMime === 'application/octet-stream'
      ? props.source.slice(0, props.source.size, videoMimeType(props.name, props.mediaType))
      : props.source
  objectUrl = URL.createObjectURL(blob)
  videoSrc.value = objectUrl
}

function onError(event: Event) {
  if (disposed) return
  const target = event.currentTarget as HTMLVideoElement | null
  if (target?.dataset.playerVersion !== String(playerKey.value)) return
  const code = target.error?.code
  releaseVideoElement()
  revokeObjectUrl()
  videoSrc.value = ''
  if (code === 3 || code === 4) {
    errorMessage.value = '当前浏览器暂不支持播放此视频编码或格式，可下载原文件后使用本地播放器打开。'
  } else if (code === 2) {
    errorMessage.value = '视频加载中断，请检查网络后重试，或下载原文件打开。'
  } else {
    errorMessage.value = '视频暂时无法预览，可重试或下载原文件后打开。'
  }
}

function retry() {
  setup()
}

watch(() => [props.source, props.name, props.mediaType], setup, { immediate: true })
onBeforeUnmount(() => {
  disposed = true
  release()
})
</script>

<template>
  <div class="video-preview" :class="{ compact }">
    <div v-if="errorMessage" class="video-fallback" role="alert">
      <i class="ri-video-off-line" aria-hidden="true" />
      <p>{{ errorMessage }}</p>
      <div class="video-fallback-actions">
        <WaoButton @click="retry">重试</WaoButton>
        <slot name="fallback-actions" />
      </div>
    </div>
    <video
      v-else-if="videoSrc"
      ref="videoEl"
      :key="playerKey"
      class="video-player"
      :data-player-version="playerKey"
      :src="videoSrc"
      :aria-label="name"
      controls
      playsinline
      preload="metadata"
      @error="onError"
    />
  </div>
</template>

<style scoped>
.video-preview {
  flex: 1;
  min-height: 0;
  width: 100%;
  display: grid;
  place-items: center;
  padding: var(--wao-space-2);
  box-sizing: border-box;
  background: var(--wao-bg-sub);
  overflow: auto;
}
.video-preview.compact {
  padding: var(--wao-space-1);
}
.video-player {
  display: block;
  max-width: 100%;
  max-height: min(68dvh, 100%);
  width: auto;
  height: auto;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-page);
}
.video-preview.compact .video-player {
  max-height: 100%;
}
.video-player:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}
.video-fallback {
  display: grid;
  justify-items: center;
  gap: var(--wao-space-2);
  max-width: 34rem;
  padding: var(--wao-space-3);
  text-align: center;
  color: var(--wao-text-3);
}
.video-fallback > i {
  font-size: var(--wao-font-title);
}
.video-fallback p {
  margin: 0;
  font-size: var(--wao-font-body);
  line-height: var(--wao-line-body);
}
.video-fallback-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: var(--wao-space-2);
}
</style>
