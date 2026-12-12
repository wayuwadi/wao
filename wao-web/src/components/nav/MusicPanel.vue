<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import WaoActionIcon from '@/components/ui/WaoActionIcon.vue'
import { musicProgress, type MusicAction, type PlayerState } from '@/api/neteaseMusic'
import { toast } from '@/composables/toast'

defineProps<{ compact: boolean }>()
const player = window.waoMusic
const state = ref<PlayerState>({ open: false })
const progress = computed(() => musicProgress(state.value.time))
const caption = computed(() => {
  if (state.value.failed) return '加载失败，打开重试'
  if (state.value.title) return state.value.artist || '网易云音乐'
  if (state.value.needsLogin) return '打开扫码登录'
  return '打开播放器'
})
const waiting = ref(false)
let timer: ReturnType<typeof setTimeout> | undefined
let revision = 0
onBeforeUnmount(() => {
  revision++
  clearTimeout(timer)
})

async function send(op: MusicAction) {
  if (!player || waiting.value) return
  const current = ++revision
  clearTimeout(timer)
  waiting.value = op !== 'status'
  try {
    const response = await player({ op })
    if (current === revision) state.value = response
  } catch {
    if (current === revision && op !== 'status') toast('暂时无法操作网易云音乐，请重试', 'ri-error-warning-line')
  } finally {
    if (current === revision) {
      waiting.value = false
      if (state.value.open) {
        timer = setTimeout(() => void send('status'), op === 'status' ? 1200 : 350)
      }
    }
  }
}
</script>

<template>
  <div class="music" :class="{ compact, opened: state.open }">
    <a v-if="!player" class="entry" href="https://music.163.com/" target="_blank" rel="noopener noreferrer"
      aria-label="网易云音乐" title="打开网易云音乐播放器">
      <WaoActionIcon icon="ri-netease-cloud-music-line" tone="accent" />
      <span v-if="!compact">网易云音乐</span>
    </a>
    <template v-else>
      <button class="entry" type="button" aria-label="网易云音乐" :disabled="waiting"
        :title="state.title || '打开网易云音乐播放器'" @click="send('open')">
        <WaoActionIcon :icon="state.playing ? 'ri-equalizer-line' : 'ri-netease-cloud-music-line'"
          tone="accent" :variant="state.open && !compact ? 'tile' : 'plain'" />
        <span v-if="!compact" class="description">
          <span>{{ state.title || '网易云音乐' }}</span>
          <small v-if="state.open">{{ caption }}</small>
        </span>
      </button>
      <template v-if="state.open && state.title">
        <div v-if="!compact" class="timeline">
          <div class="meter"><div :style="{ width: progress + '%' }" /></div>
          <small>{{ state.time }}</small>
        </div>
        <div class="controls" role="group" aria-label="音乐播放控制">
          <button v-if="!compact" aria-label="上一首" title="上一首" :disabled="waiting" @click="send('prev')">
            <WaoActionIcon icon="ri-skip-back-fill" />
          </button>
          <button class="toggle" :aria-label="state.playing ? '暂停' : '播放'" :title="state.playing ? '暂停' : '播放'"
            :disabled="waiting" @click="send('toggle')">
            <WaoActionIcon :icon="state.playing ? 'ri-pause-fill' : 'ri-play-fill'" />
          </button>
          <button v-if="!compact" aria-label="下一首" title="下一首" :disabled="waiting" @click="send('next')">
            <WaoActionIcon icon="ri-skip-forward-fill" />
          </button>
          <button v-if="!compact" aria-label="停止并关闭播放器" title="停止并关闭播放器" :disabled="waiting" @click="send('close')">
            <WaoActionIcon icon="ri-close-line" />
          </button>
        </div>
      </template>
    </template>
  </div>
</template>

<style scoped>
.music {
  flex: none;
  margin: 0 var(--wao-space-1) var(--wao-space-1);
  border-radius: var(--wao-radius-nav);
  color: var(--wao-text-2);
  font-size: var(--wao-font-body);
}
.opened { background: var(--wao-bg-sub); }
.entry, .controls button {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.entry { width: 100%; min-height: 38px; padding: var(--wao-space-1); text-align: left; text-decoration: none; box-sizing: border-box; }
.entry:hover, .controls button:hover { color: var(--wao-text); background: var(--wao-bg-hover); }
.compact .entry, .controls button { justify-content: center; }
.description, .description > * { display: block; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
small { font-size: var(--wao-font-caption); color: var(--wao-text-3); }
.controls, .timeline { display: flex; align-items: center; justify-content: space-evenly; padding: 0 var(--wao-space-1) var(--wao-space-1); }
.timeline { gap: var(--wao-space-1); font-variant-numeric: tabular-nums; }
.meter { flex: 1; height: 3px; background: var(--wao-line-control); border-radius: var(--wao-radius-control); overflow: hidden; }
.meter div { height: 100%; background: var(--wao-primary); }
.controls button { min-width: 0; width: 32px; height: 32px; padding: 0; }
.controls .toggle { color: var(--wao-primary-text); background: var(--wao-primary-soft); }
@media (pointer: coarse) { .entry, .controls button { min-height: 44px; } }
</style>
