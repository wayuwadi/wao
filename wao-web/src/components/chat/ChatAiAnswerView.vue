<script setup lang="ts">
import { computed, ref } from 'vue'
import type { AiAsk } from '@/api/conversations'
import { renderChatAiMarkdown } from '@/utils/markdown'
import { copyText } from '@/utils/clipboard'
import { noteAiRecoveryMessage } from '@/utils/noteAiRecoveryMessage'

const props = defineProps<{
  body: string
  ask?: AiAsk
  busy?: boolean
  inBranch?: boolean
}>()

const emit = defineEmits<{
  retry: [ask: AiAsk]
  cancel: [ask: AiAsk]
  followup: []
  branch: []
  saveNote: []
}>()

const contextLabel = computed(() => (props.inBranch ? '已仅继承本分支上下文' : '纯净上下文'))

function triggerBranchReply() {
  emit('branch')
  emit('followup')
}

const container = ref<HTMLElement>()

const status = computed(() => props.ask?.status ?? 'succeeded')
const isActive = computed(() => status.value === 'queued' || status.value === 'running')
const isFailed = computed(() => status.value === 'failed')
const isCancelled = computed(() => status.value === 'cancelled')
const isDone = computed(() => status.value === 'succeeded')
const html = computed(() => (isDone.value ? renderChatAiMarkdown(props.body) : ''))
const sourceLabel = computed(() => {
  if (!props.ask) return ''
  return props.ask.webSearch ? '联网查找' : '未联网'
})
const displayModelLabel = computed(() => props.ask?.usedModelLabel || props.ask?.modelLabel || '')
const fallbackNoticeText = computed(() => {
  if (!props.ask?.fallbackTriggered) return ''
  if (props.ask.fallbackNotice?.trim()) return props.ask.fallbackNotice.trim()
  const target = displayModelLabel.value || '可用模型'
  return `已自动切换至 ${target}（原模型暂不可用）`
})
const errorText = computed(() => {
  const raw = props.ask?.errorMessage || props.body
  return noteAiRecoveryMessage(raw) || raw
})
const statusLabel = computed(() => {
  if (status.value === 'queued') return props.ask?.webSearch ? '排队联网中' : '排队思考中'
  if (status.value === 'running') return props.ask?.webSearch ? '正在联网检索并整理答案' : '正在整理答案'
  if (status.value === 'failed') return '暂时未能回答'
  if (status.value === 'cancelled') return '已取消'
  return ''
})

async function onContentClick(event: MouseEvent) {
  const target = event.target instanceof Element ? event.target.closest('pre') : null
  if (!target || !container.value?.contains(target)) return
  // 仅当点击代码框右上角复制区域或按 Alt 点击时快速复制；不干扰正常选中文本与链接点击。
  const rect = target.getBoundingClientRect()
  const nearCorner = event.clientX >= rect.right - 44 && event.clientY <= rect.top + 32
  if (!nearCorner && !event.altKey) return
  const code = target.querySelector('code')?.textContent ?? target.textContent ?? ''
  if (!code.trim()) return
  event.preventDefault()
  event.stopPropagation()
  await copyText(code, '已复制代码')
}
</script>

<template>
  <div class="im-ai-answer" :data-ai-status="status">
    <div class="im-ai-head">
      <span class="im-ai-chip">
        <i class="ri-sparkling-2-line" aria-hidden="true" />
        <span>{{ sourceLabel || 'WAO AI' }}</span>
      </span>
      <span v-if="displayModelLabel" class="im-ai-model">{{ displayModelLabel }}</span>
      <span v-if="statusLabel" class="im-ai-status" role="status">{{ statusLabel }}</span>
    </div>

    <div v-if="fallbackNoticeText" class="im-ai-fallback-notice" role="status">
      <i class="ri-shuffle-line" aria-hidden="true" />
      <span>{{ fallbackNoticeText }}</span>
    </div>

    <div v-if="isActive" class="im-ai-skeleton" aria-busy="true">
      <span class="im-ai-skeleton-line im-ai-skeleton-wide" />
      <span class="im-ai-skeleton-line im-ai-skeleton-mid" />
      <p class="im-ai-placeholder">{{ body }}</p>
    </div>

    <div v-else-if="isFailed || isCancelled" class="im-ai-error">
      <p>{{ errorText }}</p>
    </div>

    <!-- eslint-disable-next-line vue/no-v-html -->
    <div v-else ref="container" class="im-formatted im-ai-md" @click="onContentClick" v-html="html" />

    <div v-if="ask || isDone" class="im-ai-actions">
      <span v-if="isDone" class="im-ai-ctx-tag">{{ contextLabel }}</span>
      <div class="im-ai-actions-right">
        <button
          v-if="isActive && ask?.canCancel"
          type="button"
          class="im-ai-btn"
          :disabled="busy"
          @click="emit('cancel', ask)"
        >
          <i class="ri-stop-circle-line" aria-hidden="true" />
          <span>取消</span>
        </button>
        <button
          v-if="(isFailed || isCancelled) && ask?.canRetry"
          type="button"
          class="im-ai-btn im-ai-btn-primary"
          :disabled="busy"
          @click="emit('retry', ask)"
        >
          <i class="ri-refresh-line" aria-hidden="true" />
          <span>重试</span>
        </button>
        <button
          v-if="isDone"
          type="button"
          class="im-ai-btn"
          @click="copyText(body, '已复制 AI 回答')"
        >
          <i class="ri-file-copy-line" aria-hidden="true" />
          <span>复制</span>
        </button>
        <button
          v-if="isDone"
          type="button"
          class="im-ai-btn"
          @click="emit('saveNote')"
        >
          <i class="ri-sticky-note-line" aria-hidden="true" />
          <span>转小记</span>
        </button>
        <button
          v-if="isDone && !inBranch"
          type="button"
          class="im-ai-btn im-ai-branch-btn"
          @click="triggerBranchReply"
        >
          <i class="ri-chat-3-line" aria-hidden="true" />
          <span>分支回复</span>
        </button>
      </div>
    </div>
  </div>
</template>
