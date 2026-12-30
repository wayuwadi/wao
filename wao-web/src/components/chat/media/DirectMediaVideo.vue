<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'

const props = withDefaults(
  defineProps<{
    stream: MediaStream | null
    label: string
    initial?: string
    /** 仅本地自拍摄像头预览镜像；对端画面与任何共享屏幕绝不镜像。 */
    mirrored?: boolean
    fit?: 'cover' | 'contain'
    speaking?: boolean
    micOn?: boolean
    showMic?: boolean
    placeholder?: string
    compact?: boolean
    zoom?: number
    pan?: { x: number; y: number }
  }>(),
  {
    initial: '',
    mirrored: false,
    fit: 'cover',
    speaking: false,
    micOn: false,
    showMic: true,
    placeholder: '',
    compact: false,
    zoom: 100,
    pan: () => ({ x: 0, y: 0 }),
  },
)

const video = ref<HTMLVideoElement>()
const hasFrame = ref(false)
const playBlocked = ref(false)
const emit = defineEmits<{ frame: [] }>()

/** 绑定后主动 play()：AbortError（切换流打断）忽略；NotAllowedError 提示轻点恢复播放。 */
function play() {
  const el = video.value
  if (!el || !el.srcObject) return
  let result: Promise<void> | undefined
  try {
    result = el.play?.()
  } catch {
    return
  }
  result?.then?.(
    () => {
      playBlocked.value = false
    },
    (error: unknown) => {
      if ((error as { name?: string })?.name === 'NotAllowedError') playBlocked.value = true
    },
  )
}

function bind(stream: MediaStream | null) {
  const el = video.value
  if (!el) return
  if (el.srcObject !== stream) {
    el.srcObject = stream
    hasFrame.value = false
    playBlocked.value = false
  }
  if (stream) {
    play()
    checkFrame()
  }
}

function checkFrame() {
  const el = video.value
  if (!el || !props.stream || hasFrame.value) return
  if (el.videoWidth > 0 && el.videoHeight > 0) {
    hasFrame.value = true
    emit('frame')
  }
}

watch(() => props.stream, bind, { flush: 'post' })
watch(video, () => bind(props.stream), { flush: 'post' })

onBeforeUnmount(() => {
  if (video.value) video.value.srcObject = null
})

const mediaStyle = computed(() => {
  const scale = props.zoom / 100
  const transforms: string[] = []
  if (scale !== 1) transforms.push(`translate(${props.pan.x}px, ${props.pan.y}px)`, `scale(${scale})`)
  if (props.mirrored) transforms.push('scaleX(-1)')
  return transforms.length ? { transform: transforms.join(' ') } : undefined
})
</script>

<template>
  <div
    class="dm-video"
    :class="{
      'is-speaking': speaking,
      'is-empty': !stream,
      'is-waiting': !!stream && !hasFrame,
      'is-compact': compact,
      'is-contain': fit === 'contain',
    }"
    :data-has-frame="hasFrame ? 'true' : 'false'"
  >
    <video
      v-show="stream"
      ref="video"
      class="dm-video-media"
      :class="{ 'is-mirrored': mirrored }"
      :style="mediaStyle"
      autoplay
      playsinline
      muted
      :aria-label="label"
      @loadedmetadata="checkFrame"
      @loadeddata="checkFrame"
      @resize="checkFrame"
      @playing="checkFrame"
      @timeupdate="checkFrame"
    />
    <div v-if="!stream || !hasFrame" class="dm-video-placeholder" aria-hidden="true">
      <span class="dm-video-avatar">{{ initial || label.slice(0, 1) }}</span>
      <span v-if="placeholder && !compact" class="dm-video-wait">{{ placeholder }}</span>
    </div>
    <button
      v-if="stream && playBlocked"
      type="button"
      class="dm-video-resume"
      data-testid="dm-video-resume"
      @click.stop="play"
    >
      <i class="ri-play-circle-line" aria-hidden="true" />轻点恢复播放
    </button>
    <span class="dm-video-label">
      <i
        v-if="showMic"
        :class="micOn ? 'ri-mic-line' : 'ri-mic-off-line'"
        aria-hidden="true"
      />
      <span class="dm-video-name">{{ label }}</span>
      <span class="dm-sr-only">{{ micOn ? '麦克风已开' : '已静音' }}</span>
    </span>
    <slot />
  </div>
</template>

<style scoped>
.dm-video {
  position: relative;
  overflow: hidden;
  width: 100%;
  height: 100%;
  container: dm-video-card / size;
  border: 1px solid var(--wao-dm-tile-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-dm-tile-bg);
  box-shadow: var(--wao-dm-tile-shadow);
  transition:
    box-shadow 0.2s ease,
    border-color 0.2s ease;
}

.dm-video.is-speaking {
  border-color: var(--wao-dm-speaking);
  box-shadow: var(--wao-dm-speaking-ring);
}

.dm-video-media {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  transform-origin: center;
  background: var(--wao-dm-tile-bg);
}

.dm-video.is-contain .dm-video-media {
  object-fit: contain;
  background: var(--wao-dm-stage-bg);
}

.dm-video-media.is-mirrored {
  transform: scaleX(-1);
}

.dm-video-placeholder {
  position: absolute;
  inset: 0;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 6px 10px 28px;
  background: var(--wao-dm-placeholder-bg);
  color: var(--wao-dm-stage-text-2);
  font-size: var(--wao-font-caption);
}

.dm-video-wait {
  line-height: 1.3;
  text-align: center;
}

@container dm-video-card (max-height: 108px) or (max-width: 200px) {
  .dm-video-placeholder {
    gap: 4px;
    padding: 4px 8px 34px;
  }
  .dm-video-avatar {
    width: 34px;
    height: 34px;
    font-size: var(--wao-font-body);
  }
  .dm-video-wait {
    line-height: 1.2;
  }
}

.dm-video.is-contain .dm-video-placeholder {
  background: var(--wao-dm-placeholder-bg);
}

.dm-video-resume {
  position: absolute;
  top: 50%;
  left: 50%;
  z-index: 2;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border: 1px solid var(--wao-dm-stage-control-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-dm-label-bg);
  color: var(--wao-dm-label-text);
  font-family: inherit;
  font-size: var(--wao-font-help);
  cursor: pointer;
  transform: translate(-50%, -50%);
}

.dm-video-avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  border-radius: 50%;
  background: var(--wao-dm-avatar-bg);
  color: var(--wao-dm-avatar-text);
  box-shadow: var(--wao-dm-avatar-ring);
  font-size: var(--wao-font-section);
  font-weight: 600;
}

.dm-video.is-compact .dm-video-avatar {
  width: 30px;
  height: 30px;
  font-size: var(--wao-font-help);
}

.dm-video-label {
  position: absolute;
  left: 6px;
  bottom: 6px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: calc(100% - 12px);
  padding: 2px 8px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-dm-label-bg);
  color: var(--wao-dm-label-text);
  font-size: var(--wao-font-caption);
  line-height: 1.5;
  pointer-events: none;
}

.dm-video-label > i {
  font-size: var(--wao-font-caption);
}

.dm-video-name {
  overflow: hidden;
  min-width: 0;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dm-video.is-compact .dm-video-label {
  left: 4px;
  bottom: 4px;
  padding: 1px 6px;
}

@media (prefers-reduced-motion: reduce) {
  .dm-video {
    transition: none;
  }
}
</style>
