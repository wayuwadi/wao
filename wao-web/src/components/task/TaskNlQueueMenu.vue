<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import CellMenu from '@/components/task/CellMenu.vue'
import { isTaskNlActiveStatus, useTaskNlQueueStore } from '@/stores/taskNlQueue'
import { useUiStore } from '@/stores/ui'
import type { TaskNlJobResult } from '@/api/taskNl'

const emit = defineEmits<{
  'resolve-conflict': [job: TaskNlJobResult]
  retry: [job: TaskNlJobResult]
}>()

const queue = useTaskNlQueueStore()
const ui = useUiStore()
const anchorEl = ref<HTMLElement | null>(null)
const open = ref(false)
const dismissingId = ref('')

const recentJobs = computed(() => queue.jobs.slice(0, 10))
const showButton = computed(() => queue.jobs.length > 0 || queue.pending.length > 0)

const buttonLabel = computed(() => {
  if (queue.pending.some(([, item]) => item.error)) return 'AI 待处理'
  if (queue.pending.length) return `AI 提交中 (${queue.pending.length})`
  if (queue.activeCount > 0) return `AI 处理中 (${queue.activeCount})`
  if (queue.conflictCount > 0) return `AI 需核对 (${queue.conflictCount})`
  if (queue.failedCount > 0) return `AI 失败 (${queue.failedCount})`
  return `AI 队列 (${queue.jobs.length})`
})

onMounted(() => {
  void queue.load()
})

function toggleMenu() {
  open.value = !open.value
  if (open.value) void queue.load()
}

function statusLabel(job: TaskNlJobResult): string {
  switch (job.status) {
    case 'QUEUED':
      return '排队中'
    case 'RUNNING':
      return '解析中'
    case 'APPLIED':
      return '已生效'
    case 'CONFLICT':
      return '待核对'
    case 'FAILED':
      return '失败'
    case 'DISMISSED':
      return '已忽略'
    default:
      return '已完成'
  }
}

function statusTone(job: TaskNlJobResult): string {
  if (isTaskNlActiveStatus(job.status)) return 'tone-active'
  if (job.status === 'APPLIED' || job.status === 'SUCCEEDED') return 'tone-success'
  if (job.status === 'CONFLICT') return 'tone-warning'
  if (job.status === 'FAILED') return 'tone-danger'
  return 'tone-muted'
}

function openTaskTarget(taskId: string) {
  open.value = false
  ui.openTask(taskId)
}

function onResolveConflict(job: TaskNlJobResult) {
  open.value = false
  emit('resolve-conflict', job)
}

async function onDismissConflict(job: TaskNlJobResult) {
  if (dismissingId.value) return
  dismissingId.value = job.id
  try {
    await queue.resolve(job.id, 'DISMISSED')
  } finally {
    dismissingId.value = ''
  }
}

function onRetry(job: TaskNlJobResult) {
  open.value = false
  emit('retry', job)
}
</script>

<template>
  <span v-if="showButton" ref="anchorEl" class="nl-queue-anchor">
    <button
      type="button"
      class="nl-queue-trigger"
      :class="{
        'is-active': queue.activeCount > 0,
        'is-attention': queue.activeCount === 0 && queue.attentionCount > 0,
      }"
      :aria-expanded="open"
      aria-label="查看 AI 后台处理队列"
      @click="toggleMenu"
    >
      <i
        :class="queue.activeCount > 0 ? 'ri-loader-4-line spin' : queue.conflictCount > 0 ? 'ri-error-warning-line' : 'ri-sparkling-2-line'"
        aria-hidden="true"
      />
      <span>{{ buttonLabel }}</span>
    </button>

    <CellMenu
      v-if="open"
      :anchor="anchorEl"
      :min-width="340"
      custom-content
      align-end
      @close="open = false"
    >
      <div class="nl-queue-panel">
        <div class="nl-queue-head">
          <div class="nl-queue-title">
            <i class="ri-sparkling-2-line" aria-hidden="true" />
            <span>AI 后台队列</span>
          </div>
          <button
            type="button"
            class="nl-queue-refresh"
            :disabled="queue.loading"
            @click="queue.load()"
          >
            {{ queue.loading ? '刷新中…' : '刷新' }}
          </button>
        </div>

        <p v-if="queue.error" class="nl-queue-error" role="alert">
          {{ queue.error }}
        </p>

        <div class="nl-queue-list">
          <div v-for="[id, item] in queue.pending" :key="id" class="nl-queue-item">
            <div class="nl-queue-item-top">
              <span class="nl-job-mode">{{ item.payload.mode === 'CREATE' ? '新建' : '更新' }}</span>
              <span class="nl-job-status" :class="item.error ? 'tone-danger' : 'tone-active'">
                {{ item.error ? '需要处理' : '已存本机，正在提交' }}
              </span>
            </div>
            <details>
              <summary class="nl-job-summary">查看指令原文</summary>
              <div class="nl-original">{{ item.payload.instruction }}</div>
            </details>
            <div v-if="item.error" class="nl-job-error">{{ item.error }}</div>
            <div v-if="item.error" class="nl-job-actions">
              <button type="button" class="nl-action-btn nl-action-primary" @click="queue.retryLocal(id)">重试</button>
              <button type="button" class="nl-action-btn" @click="queue.forget(id)">移除本机记录</button>
            </div>
          </div>
          <div v-for="job in recentJobs" :key="job.id" class="nl-queue-item">
            <div class="nl-queue-item-top">
              <span class="nl-job-mode">{{ job.mode === 'CREATE' ? '新建' : '更新' }}</span>
              <span class="nl-job-status" :class="statusTone(job)">{{ statusLabel(job) }}</span>
              <span v-if="job.capabilityLabel" class="nl-job-cap">{{ job.capabilityLabel }}</span>
            </div>

            <div class="nl-job-instruction" :title="job.instructionPreview">
              {{ job.instructionPreview || '无指令摘要' }}
            </div>

            <div v-if="job.summary" class="nl-job-summary">
              {{ job.summary }}
            </div>

            <div v-for="warning in job.appliedResult?.warnings" :key="warning" class="nl-job-error">{{ warning }}</div>
            <div v-if="job.error" class="nl-job-error">
              {{ job.error }}
            </div>

            <div
              v-if="job.status === 'APPLIED' && job.appliedResult"
              class="nl-job-links"
            >
              <button
                v-for="created in job.appliedResult.createdTasks"
                :key="created.id"
                type="button"
                class="nl-task-link"
                @click="openTaskTarget(created.id)"
              >
                <i class="ri-task-line" aria-hidden="true" />
                <span>{{ created.title }}</span>
              </button>
              <button
                v-if="job.appliedResult.updatedTaskId"
                type="button"
                class="nl-task-link"
                @click="openTaskTarget(job.appliedResult.updatedTaskId)"
              >
                <i class="ri-edit-line" aria-hidden="true" />
                <span>{{ job.appliedResult.updatedTaskTitle || '查看任务' }}</span>
              </button>
            </div>

            <div v-if="job.status === 'CONFLICT'" class="nl-job-actions">
              <button
                type="button"
                class="nl-action-btn nl-action-primary"
                @click="onResolveConflict(job)"
              >
                核对并应用
              </button>
              <button
                type="button"
                class="nl-action-btn"
                :disabled="dismissingId === job.id"
                @click="onDismissConflict(job)"
              >
                忽略
              </button>
            </div>

            <div v-else-if="job.status === 'FAILED'" class="nl-job-actions">
              <button
                type="button"
                class="nl-action-btn nl-action-primary"
                @click="onRetry(job)"
              >
                重新提交
              </button>
            </div>
          </div>
        </div>
      </div>
    </CellMenu>
  </span>
</template>

<style scoped>
.nl-queue-anchor {
  display: inline-flex;
  align-items: center;
}

.nl-queue-trigger {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px var(--wao-space-1);
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  white-space: nowrap;
  cursor: pointer;
}

.nl-queue-trigger:hover {
  background: var(--wao-bg-hover);
}

.nl-queue-trigger.is-active {
  border-color: var(--wao-primary-line);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}

.nl-queue-trigger.is-attention {
  border-color: var(--wao-warning-line);
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
}

.nl-queue-panel {
  width: min(380px, calc(100vw - 32px));
  max-height: 440px;
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-1);
  padding: var(--wao-space-2);
  color: var(--wao-text);
  font-size: var(--wao-font-help);
}

.nl-queue-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  padding-bottom: var(--wao-space-1);
  border-bottom: 1px solid var(--wao-divider);
}

.nl-queue-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
}

.nl-queue-refresh {
  padding: 2px var(--wao-space-1);
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  cursor: pointer;
}

.nl-queue-refresh:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.nl-queue-error {
  margin: 0;
  padding: var(--wao-space-1);
  border-radius: var(--wao-radius-control);
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-caption);
}

.nl-queue-list {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-1);
  overflow-y: auto;
  max-height: 360px;
}

.nl-queue-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: var(--wao-space-1);
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
}

.nl-queue-item-top {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--wao-font-caption);
}

.nl-job-mode {
  padding: 1px 6px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-hover);
  color: var(--wao-text-2);
}

.nl-job-status {
  padding: 1px 6px;
  border-radius: var(--wao-radius-pill);
}

.nl-job-status.tone-active {
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}

.nl-job-status.tone-success {
  background: var(--wao-success-bg);
  color: var(--wao-success-strong);
}

.nl-job-status.tone-warning {
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
}

.nl-job-status.tone-danger {
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
}

.nl-job-status.tone-muted {
  background: var(--wao-bg-hover);
  color: var(--wao-text-3);
}

.nl-job-cap {
  margin-inline-start: auto;
  color: var(--wao-text-3);
}

.nl-job-instruction {
  color: var(--wao-text);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.nl-original { white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }
.nl-job-summary {
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
}

.nl-job-error {
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-caption);
}

.nl-job-links {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 2px;
}

.nl-task-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px var(--wao-space-1);
  border: 1px solid var(--wao-primary-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-primary-tint);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  cursor: pointer;
}

.nl-task-link:hover {
  background: var(--wao-primary-soft);
}

.nl-job-actions {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  margin-top: 4px;
}

.nl-action-btn {
  padding: 3px var(--wao-space-1);
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  cursor: pointer;
}

.nl-action-btn:hover {
  background: var(--wao-bg-hover);
}

.nl-action-primary {
  border-color: var(--wao-primary);
  background: var(--wao-primary);
  color: var(--wao-on-primary);
}

.nl-action-primary:hover {
  background: var(--wao-primary-hover);
}

.spin {
  animation: task-nl-queue-spin 1s linear infinite;
}

@keyframes task-nl-queue-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .spin {
    animation: none;
  }
}
</style>
