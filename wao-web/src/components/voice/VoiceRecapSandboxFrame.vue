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
  version: number
  title: string
}>()

const emit = defineEmits<{
  switchTab: [tab: 'wao' | 'edit']
}>()

const frameRef = ref<HTMLIFrameElement | null>(null)
const frameHeight = ref(560)

const sandboxedHtml = computed(() => buildSandboxedRecapHtml(props.rawHtml))

watch(
  () => props.rawHtml,
  () => {
    frameHeight.value = 560
  },
)

function onMessage(event: MessageEvent) {
  const nextHeight = parseResizeMessageHeight(event, frameRef.value)
  if (nextHeight !== null && nextHeight >= SANDBOX_MIN_HEIGHT) {
    frameHeight.value = nextHeight
  }
}

onMounted(() => {
  window.addEventListener('message', onMessage)
})

onBeforeUnmount(() => {
  window.removeEventListener('message', onMessage)
})
</script>

<template>
  <div class="sandbox-recap">
    <template v-if="sandboxedHtml">
      <div class="sandbox-banner" role="status">
        <span class="sandbox-banner-main">
          <i class="ri-shield-check-line" aria-hidden="true" />
          <strong>保交互沙箱模式</strong>
          <span class="sandbox-banner-desc">无同源权限 · 离线 CSP 隔离 · 完整保留原版 SVG 与交互组件</span>
        </span>
        <span class="sandbox-version">v{{ version }} · 只读留底</span>
      </div>
      <div class="sandbox-frame-shell">
        <iframe
          ref="frameRef"
          class="recap-iframe"
          sandbox="allow-scripts"
          referrerpolicy="no-referrer"
          :srcdoc="sandboxedHtml"
          :style="{ height: `${frameHeight}px` }"
          :title="`${title} · 原版总结沙箱`"
        />
      </div>
    </template>
    <WaoEmptyState
      v-else
      icon="ri-file-text-line"
      title="暂无微信输入法原版总结"
      description="该纪要由手动粘贴原文创建，你可以直接运行 WAO 定制分析，或在可编辑文档中整理成稿。"
    >
      <template #actions>
        <WaoButton variant="primary" size="small" @click="emit('switchTab', 'wao')">
          <i class="ri-sparkling-2-line" aria-hidden="true" />运行 WAO 定制分析
        </WaoButton>
        <WaoButton variant="secondary" size="small" @click="emit('switchTab', 'edit')">
          <i class="ri-edit-line" aria-hidden="true" />前往可编辑文档
        </WaoButton>
      </template>
    </WaoEmptyState>
  </div>
</template>

<style scoped>
.sandbox-recap {
  max-width: 860px;
  margin-inline: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.sandbox-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  padding: 8px 12px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-success-bg);
  border: 1px solid var(--wao-success-line);
  color: var(--wao-success-strong);
  font-size: var(--wao-font-caption);
  line-height: 1.5;
}

.sandbox-banner-main {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.sandbox-banner-desc {
  color: var(--wao-text-2);
}

.sandbox-version {
  font-variant-numeric: tabular-nums;
  font-weight: var(--wao-weight-heading);
}

.sandbox-frame-shell {
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  overflow: hidden;
}

.recap-iframe {
  display: block;
  width: 100%;
  border: 0;
  background: var(--wao-bg-card);
}
</style>
