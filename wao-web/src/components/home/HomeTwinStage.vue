<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import twinsDayImg from '@/assets/home/twins-day.jpg'
import twinsNightImg from '@/assets/home/twins-night.jpg'

const props = defineProps<{
  darkVisual: boolean
  waoTime: boolean
}>()

const emit = defineEmits<{
  interact: []
}>()

const DAY_GREETINGS = [
  '保持自己的步调，慢慢来。',
  '喝口水，歇一歇眼睛再继续。',
  '安静陪你把今天理顺。',
] as const

const NIGHT_GREETINGS = [
  '台灯亮着，慢慢推进就好。',
  '夜深了，专注完这一小段就休息。',
  '不用赶路，安静陪你待一会儿。',
] as const

const bouncing = ref(false)
const bubble = ref('')
let bubbleIndex = 0
let bounceTimer: ReturnType<typeof setTimeout> | undefined
let bubbleTimer: ReturnType<typeof setTimeout> | undefined

function dismissBubble() {
  bubble.value = ''
  if (bubbleTimer) {
    clearTimeout(bubbleTimer)
    bubbleTimer = undefined
  }
}

function onTap() {
  bouncing.value = false
  requestAnimationFrame(() => {
    bouncing.value = true
  })
  if (bounceTimer) clearTimeout(bounceTimer)
  bounceTimer = setTimeout(() => {
    bouncing.value = false
  }, 420)

  const pool = props.waoTime ? NIGHT_GREETINGS : DAY_GREETINGS
  bubble.value = pool[bubbleIndex % pool.length]!
  bubbleIndex++
  if (bubbleTimer) clearTimeout(bubbleTimer)
  bubbleTimer = setTimeout(dismissBubble, 2400)
  emit('interact')
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && bubble.value) {
    event.stopPropagation()
    dismissBubble()
  }
}

onMounted(() => {
  document.addEventListener('keydown', onKeydown)
})

onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKeydown)
  if (bounceTimer) clearTimeout(bounceTimer)
  if (bubbleTimer) clearTimeout(bubbleTimer)
})
</script>

<template>
  <div class="twin-stage">
    <div v-if="bubble" class="twin-bubble" role="status" aria-live="polite">
      {{ bubble }}
    </div>
    <button
      type="button"
      class="twin-figure-button"
      :class="{ bouncing }"
      aria-label="双生陪伴形象"
      @click.stop="onTap"
    >
      <span class="twin-figure-frame">
        <img
          class="twin-image twin-image-day"
          :class="{ visible: !darkVisual }"
          :src="twinsDayImg"
          alt="日常模式双生陪伴形象"
          draggable="false"
        />
        <img
          class="twin-image twin-image-night"
          :class="{ visible: darkVisual }"
          :src="twinsNightImg"
          alt="夜间模式双生陪伴形象"
          draggable="false"
        />
      </span>
    </button>
  </div>
</template>

<style scoped>
.twin-stage {
  position: relative;
  width: 100%;
  height: 100%;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  padding-inline: var(--wao-space-2);
  padding-bottom: var(--wao-space-2);
  box-sizing: border-box;
  pointer-events: none;
}
.twin-figure-button {
  position: relative;
  pointer-events: auto;
  border: 0;
  padding: 0;
  background: transparent;
  cursor: pointer;
  width: min(460px, 100%);
  aspect-ratio: 4 / 3;
  display: block;
  border-radius: var(--wao-radius-card);
  transition: transform 0.28s cubic-bezier(0.22, 1, 0.36, 1);
}
.twin-figure-button:hover {
  transform: translateY(-3px);
}
.twin-figure-button.bouncing {
  animation: twinGentleTap 0.42s cubic-bezier(0.22, 1, 0.36, 1);
}
.twin-figure-button:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 4px;
}
.twin-figure-frame {
  position: relative;
  display: block;
  width: 100%;
  height: 100%;
  -webkit-mask-image: radial-gradient(ellipse 84% 82% at 50% 54%, #000 58%, transparent 98%);
  mask-image: radial-gradient(ellipse 84% 82% at 50% 54%, #000 58%, transparent 98%);
}
.twin-image {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: contain;
  object-position: center bottom;
  opacity: 0;
  transition: opacity 0.45s ease;
  user-select: none;
  pointer-events: none;
}
.twin-image.visible {
  opacity: 1;
}
.twin-bubble {
  position: absolute;
  bottom: calc(min(345px, 68%) + var(--wao-space-1));
  left: 50%;
  transform: translateX(-50%);
  z-index: 3;
  max-width: min(260px, calc(100% - 24px));
  padding: 8px 14px;
  border: 1px solid var(--wao-home-pill-border);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-home-pill-bg);
  color: var(--wao-text);
  font-size: var(--wao-font-caption);
  line-height: 1.5;
  white-space: nowrap;
  box-shadow: var(--wao-home-bubble-shadow);
  backdrop-filter: blur(12px);
  pointer-events: none;
}
@keyframes twinGentleTap {
  0% {
    transform: translateY(0) scale(1);
  }
  40% {
    transform: translateY(-7px) scale(1.018);
  }
  100% {
    transform: translateY(0) scale(1);
  }
}
@media (max-width: 960px) {
  .twin-stage {
    align-items: center;
    padding-bottom: var(--wao-space-1);
  }
  .twin-figure-button {
    width: min(360px, 88vw);
  }
  .twin-bubble {
    bottom: auto;
    top: 4px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .twin-figure-button,
  .twin-image {
    transition: none;
  }
  .twin-figure-button:hover,
  .twin-figure-button.bouncing {
    animation: none;
    transform: none;
  }
}
</style>
