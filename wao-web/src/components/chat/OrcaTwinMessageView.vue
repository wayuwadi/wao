<script setup lang="ts">
import { computed, ref } from 'vue'
import type { MessageMeta } from '@/api/conversations'
import { renderChatAiMarkdown } from '@/utils/markdown'
import { copyText } from '@/utils/clipboard'

const props = defineProps<{
  body: string
  meta: MessageMeta
  canOperate?: boolean
  busy?: boolean
  defaultExpanded?: boolean
  inBranch?: boolean
}>()

const emit = defineEmits<{
  cancel: [dispatchId: string]
  retry: [dispatchId: string]
  saveNote: []
  followup: []
  branch: []
}>()

const contextLabel = computed(() =>
  props.inBranch || props.meta.branchContextIsolated || props.meta.autoFollowup
    ? '已仅继承本分支上下文'
    : '纯净上下文',
)

function triggerBranchReply() {
  emit('branch')
  emit('followup')
}

const expanded = ref(Boolean(props.defaultExpanded))

const state = computed(() => props.meta.state ?? 'succeeded')
const isQueued = computed(() => state.value === 'queued')
const isOfflineQueued = computed(() => state.value === 'offline_queued')
const isRunning = computed(() => state.value === 'running')
const isActive = computed(() => isQueued.value || isOfflineQueued.value || isRunning.value)
const isFailed = computed(() => state.value === 'failed')
const isCancelled = computed(() => state.value === 'cancelled')
const isTimeout = computed(() => state.value === 'timeout')
const isSucceeded = computed(() => state.value === 'succeeded')

const charCount = computed(() => {
  if (typeof props.meta.charCount === 'number' && props.meta.charCount > 0) return props.meta.charCount
  return [...(props.body || '')].length
})

const isCollapsible = computed(() => {
  if (!isSucceeded.value) return false
  if (typeof props.meta.collapsible === 'boolean') return props.meta.collapsible
  return charCount.value > 300
})

const statusText = computed(() => {
  const botName = props.meta.botName || '数字分身'
  if (isQueued.value) {
    return props.meta.nodeLabel
      ? `${botName} · 等待节点 ${props.meta.nodeLabel} 认领…`
      : `${botName} · 等待节点认领…`
  }
  if (isOfflineQueued.value) {
    return props.body || '节点暂离线，已排队等待上线（30 分钟内有效）'
  }
  if (isRunning.value) {
    return `${botName} · 正在调研整理中…`
  }
  if (isCancelled.value) return props.body || '已取消本次分身请求'
  if (isTimeout.value) return props.body || '节点超时未响应，本次已自动结束'
  if (isFailed.value) return props.meta.errorMessage || props.body || '分身执行失败，请稍后重试'
  return ''
})

const cardTitle = computed(() => {
  if (props.meta.cardTitle && props.meta.cardTitle.trim()) return props.meta.cardTitle.trim()
  const firstLine = (props.body || '')
    .split(/\r?\n/)
    .map((line) => line.replace(/^[#>*`\-\s]+/, '').replace(/\*\*/g, '').trim())
    .find(Boolean)
  return firstLine ? [...firstLine].slice(0, 42).join('') : `${props.meta.botName || '数字分身'} · 整理结果`
})

const displayBody = computed(() => {
  const raw = props.body || ''
  if (!isCollapsible.value) return raw
  const lines = raw.split(/\r?\n/)
  const firstIdx = lines.findIndex((line) => line.trim().length > 0)
  if (firstIdx >= 0) {
    const first = lines[firstIdx]!.trim()
    if (/^#{1,3}\s+/.test(first)) {
      const heading = first.replace(/^#{1,3}\s+/, '').replace(/\*\*/g, '').trim()
      if (heading === cardTitle.value) {
        return lines.slice(firstIdx + 1).join('\n').trimStart()
      }
    }
  }
  return raw
})

const previewMarkdown = computed(() => {
  if (!isCollapsible.value || expanded.value) return displayBody.value
  const lines = displayBody.value.split(/\r?\n/)
  const picked: string[] = []
  let nonEmpty = 0
  for (const line of lines) {
    picked.push(line)
    if (line.trim()) nonEmpty += 1
    if (nonEmpty >= 7 || picked.length >= 9) break
  }
  return picked.join('\n')
})

const renderedHtml = computed(() =>
  isSucceeded.value ? renderChatAiMarkdown(isCollapsible.value ? previewMarkdown.value : displayBody.value) : '',
)

const canCancel = computed(() =>
  Boolean(isActive.value && props.meta.cancellable !== false && props.canOperate && props.meta.dispatchId),
)

const canRetry = computed(() =>
  Boolean(
    (isFailed.value || isCancelled.value || isTimeout.value) &&
      props.meta.retryable !== false &&
      props.canOperate &&
      props.meta.dispatchId,
  ),
)

async function copyReply() {
  await copyText(props.body || '', '已复制分身回复')
}
</script>

<template>
  <div class="im-twin-view" :data-twin-state="state">
    <!-- 1. 单一原地演化状态态（排队中 / 离线排队 / 执行中 / 已取消 / 超时 / 失败） -->
    <div
      v-if="!isSucceeded"
      class="im-twin-status"
      :class="{
        'is-running': isRunning || isQueued,
        'is-warn': isOfflineQueued || isTimeout,
        'is-failed': isFailed,
        'is-muted': isCancelled,
      }"
      role="status"
    >
      <span
        v-if="isRunning || isQueued"
        class="im-twin-pulse-dot"
        aria-hidden="true"
      />
      <i
        v-else-if="isOfflineQueued || isTimeout"
        class="ri-time-line im-twin-status-icon"
        aria-hidden="true"
      />
      <i
        v-else-if="isFailed"
        class="ri-error-warning-line im-twin-status-icon"
        aria-hidden="true"
      />
      <i
        v-else
        class="ri-indeterminate-circle-line im-twin-status-icon"
        aria-hidden="true"
      />
      <span class="im-twin-status-text">{{ statusText }}</span>
      <button
        v-if="canCancel"
        type="button"
        class="im-twin-action-btn"
        :disabled="busy"
        @click="emit('cancel', meta.dispatchId!)"
      >
        取消
      </button>
      <button
        v-if="canRetry"
        type="button"
        class="im-twin-action-btn im-twin-action-primary"
        :disabled="busy"
        @click="emit('retry', meta.dispatchId!)"
      >
        <i class="ri-refresh-line" aria-hidden="true" />
        <span>重试</span>
      </button>
    </div>

    <!-- 2. 正式成果：> 300 字结构化可折叠线框成果卡 -->
    <div v-else-if="isCollapsible" class="im-twin-card" :class="{ 'is-expanded': expanded }">
      <div class="im-twin-card-head">
        <div class="im-twin-card-title-row">
          <span class="im-twin-card-title">{{ cardTitle }}</span>
          <span class="im-twin-card-count">共 {{ charCount }} 字</span>
        </div>
        <p v-if="meta.cardSummary && !expanded" class="im-twin-card-summary">
          {{ meta.cardSummary }}
        </p>
      </div>
      <div class="im-twin-card-body" :class="{ 'is-collapsed': !expanded }">
        <!-- eslint-disable-next-line vue/no-v-html -->
        <div class="im-formatted im-ai-md im-twin-md" v-html="renderedHtml" />
      </div>
      <div class="im-twin-card-foot">
        <div class="im-twin-foot-left">
          <button
            type="button"
            class="im-twin-expand-btn"
            :aria-expanded="expanded"
            @click="expanded = !expanded"
          >
            <span>{{ expanded ? '收起全文' : `展开全文（共 ${charCount} 字）` }}</span>
            <i :class="expanded ? 'ri-arrow-up-s-line' : 'ri-arrow-down-s-line'" aria-hidden="true" />
          </button>
          <span class="im-twin-followup-tag">{{ contextLabel }}</span>
        </div>
        <div class="im-twin-foot-actions">
          <button type="button" class="im-twin-action-btn" @click="copyReply">
            <i class="ri-file-copy-line" aria-hidden="true" />
            <span>复制</span>
          </button>
          <button type="button" class="im-twin-action-btn" @click="emit('saveNote')">
            <i class="ri-sticky-note-line" aria-hidden="true" />
            <span>转小记</span>
          </button>
          <button
            v-if="!inBranch"
            type="button"
            class="im-twin-action-btn im-twin-branch-btn"
            @click="triggerBranchReply"
          >
            <i class="ri-chat-3-line" aria-hidden="true" />
            <span>分支回复</span>
          </button>
        </div>
      </div>
    </div>

    <!-- 3. 正式成果：<= 300 字标准群消息气泡（无外层卡片套壳） -->
    <div v-else class="im-twin-short">
      <!-- eslint-disable-next-line vue/no-v-html -->
      <div class="im-formatted im-ai-md im-twin-md" v-html="renderedHtml" />
      <div class="im-twin-short-foot">
        <span class="im-twin-followup-tag">{{ contextLabel }}</span>
        <div class="im-twin-foot-actions">
          <button type="button" class="im-twin-action-btn" @click="copyReply">
            <i class="ri-file-copy-line" aria-hidden="true" />
            <span>复制</span>
          </button>
          <button type="button" class="im-twin-action-btn" @click="emit('saveNote')">
            <i class="ri-sticky-note-line" aria-hidden="true" />
            <span>转小记</span>
          </button>
          <button
            v-if="!inBranch"
            type="button"
            class="im-twin-action-btn im-twin-branch-btn"
            @click="triggerBranchReply"
          >
            <i class="ri-chat-3-line" aria-hidden="true" />
            <span>分支回复</span>
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
