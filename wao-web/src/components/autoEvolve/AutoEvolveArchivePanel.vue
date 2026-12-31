<script setup lang="ts">
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import type { AutoEvolveRun } from '@/api/autoEvolve'
import { ensureSelfRoom, send as sendConversationMessage, type Room } from '@/api/conversations'
import {
  formatAutoEvolveEventStage,
  formatAutoEvolveScope,
  formatAutoEvolveStatusLabel,
  formatAutoEvolveStopReason,
  formatRunArchiveMarkdown,
  formatRunDuration,
  formatRunShareSummary,
  parseAutoEvolveSummaryMarkdown,
  parseAutoEvolveTime,
} from '@/composables/useAutoEvolve'
import { toast } from '@/composables/toast'
import { useConversations } from '@/stores/conversations'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'

const props = defineProps<{
  runs: AutoEvolveRun[]
  loading?: boolean
  nowMs: number
}>()

const emit = defineEmits<{
  closeModal: []
  reuseConfig: [run: AutoEvolveRun]
}>()

const router = useRouter()
const data = useDataStore()
const session = useSessionStore()
const conversations = useConversations()

const expandedId = ref<string | null>(props.runs[0]?.id ?? null)
const savingNoteId = ref<string | null>(null)
const sharingChatId = ref<string | null>(null)

function toggleExpand(runId: string) {
  expandedId.value = expandedId.value === runId ? null : runId
}

function formatDateTimeShort(raw: string | null | undefined): string {
  const ms = parseAutoEvolveTime(raw)
  if (!Number.isFinite(ms)) return raw || '--'
  return new Date(ms).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
}

function formatClock(raw: string | null | undefined): string {
  const ms = parseAutoEvolveTime(raw)
  if (!Number.isFinite(ms)) return raw || '--'
  return new Date(ms).toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
}

function statusBadgeClass(status: string): string {
  switch (status) {
    case 'COMPLETED':
      return 'is-completed'
    case 'RUNNING':
      return 'is-running'
    case 'STOPPING':
    case 'STOPPED':
      return 'is-stopped'
    case 'FAILED':
      return 'is-failed'
    default:
      return ''
  }
}

function makeNonce(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `ae-report-${crypto.randomUUID()}`
  }
  return `ae-report-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      /* fallback below */
    }
  }
  if (typeof document === 'undefined') return false
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.opacity = '0'
    area.style.pointerEvents = 'none'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(area)
    return ok
  } catch {
    return false
  }
}

async function handleSaveAsNote(run: AutoEvolveRun) {
  if (savingNoteId.value) return
  savingNoteId.value = run.id
  try {
    const markdown = formatRunArchiveMarkdown(run)
    const title = `自进化战报 · ${formatDateTimeShort(run.startedAt)}`
    const noteId = await data.addNote(markdown, title, undefined, undefined, ['自进化', '战报档案'])
    if (!noteId) {
      toast('保存战报小记失败，请重试', 'ri-error-warning-line')
      return
    }
    toast(`已存为战报小记「${title}」`, 'ri-checkbox-circle-line', {
      duration: 5000,
      action: {
        label: '去查看',
        run: () => {
          emit('closeModal')
          void router?.push({ path: '/notes', query: { note: noteId } })
        },
      },
    })
  } catch (err) {
    const msg = err instanceof Error && err.message ? err.message : '保存战报小记失败，请重试'
    toast(msg, 'ri-error-warning-line')
  } finally {
    savingNoteId.value = null
  }
}

function findSelfRoom(): Room | undefined {
  const me = session.userId
  const people = conversations.state.people
  return conversations.state.rooms.find(
    (room) =>
      room.isSelfChat ||
      (room.direct && !people.some((person) => person.roomId === room.id && person.memberId !== me)),
  )
}

async function handleShareToSelfChat(run: AutoEvolveRun) {
  if (sharingChatId.value) return
  sharingChatId.value = run.id
  const summary = formatRunShareSummary(run)
  try {
    let roomId = findSelfRoom()?.id || ''
    if (!roomId) {
      try {
        roomId = await ensureSelfRoom()
      } catch {
        roomId = ''
      }
    }
    if (!roomId) {
      toast('暂未定位到自我对话，可直接复制战报摘要发送', 'ri-information-line', {
        duration: 5000,
        action: {
          label: '复制战报摘要',
          run: async () => {
            const ok = await copyTextToClipboard(summary)
            toast(ok ? '已复制战报摘要' : '复制失败，请手动复制', ok ? 'ri-file-copy-line' : 'ri-error-warning-line')
          },
        },
      })
      return
    }
    await sendConversationMessage(roomId, {
      nonce: makeNonce(),
      body: summary,
    })
    toast('已发送战报摘要到自我对话', 'ri-chat-check-line', {
      duration: 5000,
      action: {
        label: '去查看',
        run: () => {
          emit('closeModal')
          void router?.push({ path: '/communication', query: { room: roomId } })
        },
      },
    })
  } catch {
    toast('发送到自我对话失败，可直接复制战报摘要保存', 'ri-information-line', {
      duration: 5000,
      action: {
        label: '复制战报摘要',
        run: async () => {
          const ok = await copyTextToClipboard(summary)
          toast(ok ? '已复制战报摘要' : '复制失败，请手动复制', ok ? 'ri-file-copy-line' : 'ri-error-warning-line')
        },
      },
    })
  } finally {
    sharingChatId.value = null
  }
}
</script>

<template>
  <section class="ae-archive" data-testid="ae-archive-panel" aria-label="历次自进化战报档案">
    <p v-if="loading && !runs.length" class="ae-archive-empty">
      <i class="ri-loader-4-line" aria-hidden="true"></i>
      <span>正在加载历次自进化战报…</span>
    </p>
    <div v-else-if="!runs.length" class="ae-archive-empty-card" data-testid="ae-archive-empty">
      <i class="ri-history-line ae-archive-empty-icon" aria-hidden="true"></i>
      <strong>暂无自进化战报档案</strong>
      <p>完成首次自进化后，历次耗时、交付 PR、轮次时间线与收口摘要都会沉淀在这里。</p>
    </div>

    <div v-else class="ae-archive-list">
      <article
        v-for="run in runs"
        :key="run.id"
        class="ae-archive-card"
        :class="{ 'is-expanded': expandedId === run.id }"
        :data-testid="`ae-archive-item-${run.id}`"
      >
        <button
          type="button"
          class="ae-archive-head"
          :aria-expanded="expandedId === run.id"
          :data-testid="`ae-archive-toggle-${run.id}`"
          @click="toggleExpand(run.id)"
        >
          <div class="ae-archive-head-main">
            <div class="ae-archive-title-row">
              <span class="ae-archive-date wao-tabular">{{ formatDateTimeShort(run.startedAt) }}</span>
              <span class="ae-status-badge" :class="statusBadgeClass(run.status)">
                {{ formatAutoEvolveStatusLabel(run.status) }}
              </span>
              <span class="ae-archive-scope">{{ formatAutoEvolveScope(run.scope) }}</span>
            </div>
            <div class="ae-archive-metrics wao-tabular">
              <span>耗时 {{ formatRunDuration(run.startedAt, run.endedAt, nowMs) }}</span>
              <span aria-hidden="true">·</span>
              <span>{{ run.currentRound }}/{{ run.maxRounds }} 轮</span>
              <span aria-hidden="true">·</span>
              <strong>{{ run.deliveredPrs.length }} PR</strong>
              <template v-if="run.stopReason">
                <span aria-hidden="true">·</span>
                <span class="ae-archive-reason">{{ formatAutoEvolveStopReason(run.stopReason) }}</span>
              </template>
            </div>
          </div>
          <i
            class="ae-archive-chevron"
            :class="expandedId === run.id ? 'ri-arrow-up-s-line' : 'ri-arrow-down-s-line'"
            aria-hidden="true"
          ></i>
        </button>

        <div v-if="expandedId === run.id" class="ae-archive-detail" :data-testid="`ae-archive-detail-${run.id}`">
          <p v-if="run.focusPrompt" class="ae-archive-focus">
            <span class="ae-archive-focus-label">本次焦点</span>
            <span>{{ run.focusPrompt }}</span>
          </p>

          <div class="ae-archive-block">
            <h4 class="ae-archive-subhead">交付 PR（{{ run.deliveredPrs.length }}）</h4>
            <ul v-if="run.deliveredPrs.length" class="ae-archive-pr-list">
              <li v-for="pr in run.deliveredPrs" :key="pr.number" class="ae-archive-pr-row">
                <span class="ae-archive-pr-num wao-tabular">#{{ pr.number }}</span>
                <span class="ae-archive-pr-title">{{ pr.title }}</span>
                <code v-if="pr.sha" class="ae-archive-pr-sha">{{ pr.sha.slice(0, 7) }}</code>
                <a
                  v-if="pr.url"
                  class="ae-archive-pr-link"
                  :href="pr.url"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  查看 ↗
                </a>
              </li>
            </ul>
            <p v-else class="ae-archive-muted">本次未合入新 PR</p>
          </div>

          <div v-if="run.events.length" class="ae-archive-block">
            <h4 class="ae-archive-subhead">轮次时间线（{{ run.events.length }}）</h4>
            <ul class="ae-archive-timeline">
              <li v-for="(ev, idx) in run.events" :key="`${ev.at}-${idx}`" class="ae-archive-tl-row">
                <span class="ae-archive-tl-time wao-tabular">{{ formatClock(ev.at) }}</span>
                <span class="ae-archive-tl-stage">{{ formatAutoEvolveEventStage(ev.stage) }}</span>
                <span class="ae-archive-tl-text">{{ ev.summary }}</span>
              </li>
            </ul>
          </div>

          <div v-if="parseAutoEvolveSummaryMarkdown(run.summaryMarkdown).length" class="ae-archive-block">
            <h4 class="ae-archive-subhead">收口摘要</h4>
            <div class="ae-archive-summary" data-testid="ae-archive-summary">
              <template v-for="(block, bIdx) in parseAutoEvolveSummaryMarkdown(run.summaryMarkdown)" :key="bIdx">
                <p v-if="block.type === 'heading'" class="ae-summary-heading">
                  <template v-for="(seg, sIdx) in block.segments" :key="sIdx">
                    <strong v-if="seg.bold">{{ seg.text }}</strong>
                    <code v-else-if="seg.code" class="ae-summary-code">{{ seg.text }}</code>
                    <span v-else>{{ seg.text }}</span>
                  </template>
                </p>
                <p v-else-if="block.type === 'bullet'" class="ae-summary-bullet">
                  <span class="ae-summary-dot" aria-hidden="true">•</span>
                  <span>
                    <template v-for="(seg, sIdx) in block.segments" :key="sIdx">
                      <strong v-if="seg.bold">{{ seg.text }}</strong>
                      <code v-else-if="seg.code" class="ae-summary-code">{{ seg.text }}</code>
                      <span v-else>{{ seg.text }}</span>
                    </template>
                  </span>
                </p>
                <p v-else class="ae-summary-para">
                  <template v-for="(seg, sIdx) in block.segments" :key="sIdx">
                    <strong v-if="seg.bold">{{ seg.text }}</strong>
                    <code v-else-if="seg.code" class="ae-summary-code">{{ seg.text }}</code>
                    <span v-else>{{ seg.text }}</span>
                  </template>
                </p>
              </template>
            </div>
          </div>

          <div class="ae-archive-actions">
            <button
              type="button"
              class="ae-archive-btn is-primary"
              :disabled="savingNoteId === run.id"
              data-testid="ae-archive-save-note-btn"
              @click="handleSaveAsNote(run)"
            >
              <i class="ri-sticky-note-add-line" aria-hidden="true"></i>
              <span>{{ savingNoteId === run.id ? '正在存小记…' : '存为战报小记' }}</span>
            </button>
            <button
              type="button"
              class="ae-archive-btn"
              :disabled="sharingChatId === run.id"
              data-testid="ae-archive-share-chat-btn"
              @click="handleShareToSelfChat(run)"
            >
              <i class="ri-chat-forward-line" aria-hidden="true"></i>
              <span>{{ sharingChatId === run.id ? '正在发送…' : '发到自我对话' }}</span>
            </button>
            <button
              type="button"
              class="ae-archive-btn is-ghost"
              data-testid="ae-archive-reuse-btn"
              @click="emit('reuseConfig', run)"
            >
              <i class="ri-history-line" aria-hidden="true"></i>
              <span>沿用此配置</span>
            </button>
          </div>
        </div>
      </article>
    </div>
  </section>
</template>

<style scoped>
.ae-archive {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}

.ae-archive-empty {
  margin: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 28px 16px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
}

.ae-archive-empty-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 32px 20px;
  border: 1px dashed var(--wao-line-control);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-sub);
  text-align: center;
}

.ae-archive-empty-icon {
  font-size: var(--wao-font-title);
  color: var(--wao-text-3);
}

.ae-archive-empty-card strong {
  color: var(--wao-text);
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
}

.ae-archive-empty-card p {
  margin: 0;
  max-width: 420px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
  line-height: 1.5;
}

.ae-archive-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ae-archive-card {
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
  overflow: hidden;
  transition: border-color 0.15s ease;
}

.ae-archive-card.is-expanded {
  border-color: var(--wao-primary-line);
}

.ae-archive-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  width: 100%;
  padding: 11px 14px;
  border: 0;
  background: transparent;
  text-align: left;
  cursor: pointer;
  transition: background-color 0.15s ease;
}

.ae-archive-head:hover {
  background: var(--wao-bg-hover);
}

.ae-archive-head:focus-visible,
.ae-archive-btn:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: -2px;
}

.ae-archive-head-main {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  flex: 1;
}

.ae-archive-title-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.ae-archive-date {
  color: var(--wao-text);
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
}

.ae-status-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: var(--wao-radius-pill);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
}

.ae-status-badge.is-completed {
  background: var(--wao-success-bg);
  color: var(--wao-success-strong);
}

.ae-status-badge.is-running {
  background: var(--wao-orca-working-bg);
  color: var(--wao-orca-working-fg);
}

.ae-status-badge.is-stopped {
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
}

.ae-status-badge.is-failed {
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
}

.ae-archive-scope {
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
}

.ae-archive-metrics {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.ae-archive-metrics strong {
  color: var(--wao-primary-text);
  font-weight: var(--wao-weight-heading);
}

.ae-archive-reason {
  color: var(--wao-text-2);
}

.ae-archive-chevron {
  flex: none;
  font-size: var(--wao-font-section);
  color: var(--wao-text-3);
}

.ae-archive-detail {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 14px 12px;
  border-top: 1px solid var(--wao-divider);
  background: var(--wao-bg-sub);
}

.ae-archive-focus {
  margin: 0;
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 7px 10px;
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
}

.ae-archive-focus-label {
  flex: none;
  color: var(--wao-primary-text);
  font-weight: var(--wao-weight-heading);
}

.ae-archive-block {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ae-archive-subhead {
  margin: 0;
  color: var(--wao-text);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
}

.ae-archive-pr-list,
.ae-archive-timeline {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.ae-archive-pr-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 10px;
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  font-size: var(--wao-font-caption);
}

.ae-archive-pr-num {
  flex: none;
  color: var(--wao-primary-text);
  font-weight: var(--wao-weight-heading);
}

.ae-archive-pr-title {
  flex: 1;
  min-width: 0;
  color: var(--wao-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ae-archive-pr-sha {
  flex: none;
  padding: 1px 6px;
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.ae-archive-pr-link {
  flex: none;
  color: var(--wao-link);
  text-decoration: none;
  white-space: nowrap;
}

.ae-archive-pr-link:hover {
  text-decoration: underline;
}

.ae-archive-muted {
  margin: 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.ae-archive-tl-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 5px 9px;
  border-left: 2px solid var(--wao-primary-line);
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-bg-card);
  font-size: var(--wao-font-caption);
}

.ae-archive-tl-time {
  flex: none;
  color: var(--wao-text-3);
}

.ae-archive-tl-stage {
  flex: none;
  padding: 1px 7px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-weight: var(--wao-weight-heading);
}

.ae-archive-tl-text {
  color: var(--wao-text-2);
  overflow-wrap: anywhere;
}

.ae-archive-summary {
  margin: 0;
  padding: 8px 10px;
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-family: inherit;
  font-size: var(--wao-font-caption);
  line-height: 1.5;
  word-break: break-word;
}

.ae-summary-heading,
.ae-summary-bullet,
.ae-summary-para {
  margin: 0;
  color: var(--wao-text-2);
}

.ae-summary-heading {
  color: var(--wao-text);
  font-weight: var(--wao-weight-heading);
}

.ae-summary-bullet {
  display: flex;
  align-items: baseline;
  gap: 6px;
}

.ae-summary-dot {
  flex: none;
  color: var(--wao-primary-text);
}

.ae-summary-heading strong,
.ae-summary-bullet strong,
.ae-summary-para strong {
  color: var(--wao-text);
  font-weight: var(--wao-weight-heading);
}

.ae-summary-code {
  padding: 0 4px;
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-bg-sub);
  color: var(--wao-text);
  font-family: var(--wao-font-mono);
  font-size: var(--wao-font-caption);
}

.ae-archive-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding-top: 4px;
}

.ae-archive-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 32px;
  padding: 0 12px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font: inherit;
  font-size: var(--wao-font-caption);
  font-weight: 500;
  cursor: pointer;
  transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}

.ae-archive-btn:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.ae-archive-btn.is-primary {
  border-color: var(--wao-primary-line);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-weight: var(--wao-weight-heading);
}

.ae-archive-btn.is-primary:hover:not(:disabled) {
  border-color: var(--wao-primary);
  background: var(--wao-primary-soft-2);
}

.ae-archive-btn.is-ghost {
  margin-left: auto;
}

.ae-archive-btn:disabled {
  opacity: 0.6;
  cursor: wait;
}

@media (max-width: 640px) {
  .ae-archive-btn.is-ghost {
    margin-left: 0;
  }
}
</style>
