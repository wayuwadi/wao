<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoEmptyState from '@/components/ui/WaoEmptyState.vue'
import {
  buildSandboxedRecapHtml,
  parseResizeMessageHeight,
  SANDBOX_MIN_HEIGHT,
} from '@/utils/voiceRecordingContent'

const props = defineProps<{
  rawHtml: string | null
  title: string
}>()

const emit = defineEmits<{
  switchTab: [tab: 'edit' | 'asr']
}>()

const rootRef = ref<HTMLElement | null>(null)
const frameRef = ref<HTMLIFrameElement | null>(null)
// 内容上报高度 + 阅读区可视高度：取较大者，避免窄框内翻滚，也避免下方大片空白。
const reportedHeight = ref(0)
const viewportHeight = ref(0)
// 内容变化时整体重建 iframe，避免原地替换 srcdoc 后出现空白文档。
const frameKey = ref(0)
let rootObserver: ResizeObserver | null = null

const sandboxedHtml = computed(() => buildSandboxedRecapHtml(props.rawHtml))
const frameHeight = computed(() => Math.max(reportedHeight.value, viewportHeight.value, SANDBOX_MIN_HEIGHT))

watch(
  () => props.rawHtml,
  () => {
    reportedHeight.value = 0
    frameKey.value += 1
  },
)

function onMessage(event: MessageEvent) {
  const nextHeight = parseResizeMessageHeight(event, frameRef.value)
  if (nextHeight !== null && nextHeight >= SANDBOX_MIN_HEIGHT) {
    reportedHeight.value = nextHeight
  }
}

function measureViewport() {
  const el = rootRef.value
  if (el) viewportHeight.value = Math.floor(el.clientHeight)
}

onMounted(() => {
  window.addEventListener('message', onMessage)
  measureViewport()
  if (typeof ResizeObserver !== 'undefined' && rootRef.value) {
    rootObserver = new ResizeObserver(measureViewport)
    rootObserver.observe(rootRef.value)
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('message', onMessage)
  rootObserver?.disconnect()
  rootObserver = null
})
</script>

<template>
  <div ref="rootRef" class="sandbox-recap">
    <iframe
      v-if="sandboxedHtml"
      :key="frameKey"
      ref="frameRef"
      class="recap-iframe"
      sandbox="allow-scripts"
      referrerpolicy="no-referrer"
      :srcdoc="sandboxedHtml"
      :style="{ height: `${frameHeight}px` }"
      :title="`${title} · 总结`"
    />
    <WaoEmptyState
      v-else
      icon="ri-file-text-line"
      title="这条纪要暂无总结"
      description="它由手动粘贴的原文创建，可以在「可编辑」里整理成稿，或直接查看「原文」。"
    >
      <template #actions>
        <WaoButton variant="primary" size="small" @click="emit('switchTab', 'edit')">
          <i class="ri-edit-line" aria-hidden="true" />去可编辑
        </WaoButton>
        <WaoButton variant="secondary" size="small" @click="emit('switchTab', 'asr')">
          <i class="ri-mic-line" aria-hidden="true" />查看原文
        </WaoButton>
      </template>
    </WaoEmptyState>
  </div>
</template>

<style scoped>
.sandbox-recap {
  width: 100%;
  height: 100%;
  min-height: 0;
}

.recap-iframe {
  display: block;
  width: 100%;
  border: 0;
  background: var(--wao-bg-card);
}
</style>
