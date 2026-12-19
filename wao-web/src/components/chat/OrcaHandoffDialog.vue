<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import { copyText } from '@/utils/clipboard'
import {
  buildOrcaClipboardFallback,
  buildOrcaHandoffMarkdown,
  loadOrcaPrefs,
  saveOrcaPrefs,
  type ChatOrcaHandoffPayload,
  type OrcaLocalRecord,
} from '@/utils/chatOrcaHandoff'
import type {
  OrcaBotInfo,
  OrcaSendMode,
  OrcaSendRequest,
  OrcaSendResult,
  OrcaStagedFile,
} from '@/utils/desktopHost'

const props = defineProps<{
  payload: ChatOrcaHandoffPayload
  memberId: string
  existingRecord?: OrcaLocalRecord | null
  resolveImageSrc?: (rawUrl: string) => string
}>()

const emit = defineEmits<{
  close: []
  sent: [result: OrcaSendResult]
}>()

const savedPrefs = loadOrcaPrefs(props.memberId)
const loading = ref(true)
const launching = ref(false)
const sending = ref(false)
const installed = ref(true)
const running = ref(true)
const loadError = ref('')
const submitError = ref('')
const bots = ref<OrcaBotInfo[]>([])
const selectedBotId = ref(savedPrefs.botId)
const mode = ref<OrcaSendMode>(savedPrefs.mode)
const instruction = ref('')
const includeQuotes = ref(props.payload.quotes.length > 0)
const selectedAttachmentIds = ref<string[]>(
  props.payload.attachments.filter((att) => att.selectable).map((att) => att.id),
)

interface PendingRetryState {
  request: OrcaSendRequest
  retryRequestId: string
  retryHandoffId?: string
  retryStagedFiles?: OrcaStagedFile[]
}
const pendingRetry = ref<PendingRetryState | null>(null)

const selectedBot = computed(() => bots.value.find((bot) => bot.id === selectedBotId.value))
const visibleAttachments = computed(() =>
  props.payload.attachments.filter((att) => !att.isQuote || includeQuotes.value),
)
const textPreview = computed(() =>
  props.payload.messages
    .map((m) => m.textWithMarkers || '（仅附件消息）')
    .join('\n')
    .trim(),
)
const existingTimeLabel = computed(() => {
  if (!props.existingRecord?.sentAt) return ''
  const date = new Date(props.existingRecord.sentAt)
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
})
const canSend = computed(() => {
  if (loading.value || sending.value || !installed.value || !running.value) return false
  if (pendingRetry.value) return true
  const bot = selectedBot.value
  return Boolean(bot && !bot.paused)
})

function imagePreviewSrc(path: string): string {
  return props.resolveImageSrc?.(path) || path
}

function toggleAttachment(id: string, checked: boolean) {
  if (pendingRetry.value) return
  const next = new Set(selectedAttachmentIds.value)
  if (checked) next.add(id)
  else next.delete(id)
  selectedAttachmentIds.value = [...next]
}

async function fetchBots() {
  const bridge = window.waoOrcaBridge
  if (!bridge) {
    installed.value = false
    running.value = false
    loadError.value = '当前窗口不支持本机 Orca 桥接。'
    loading.value = false
    return
  }
  loading.value = true
  loadError.value = ''
  try {
    const status = await bridge.listBots()
    installed.value = status.installed
    running.value = status.running
    bots.value = status.bots ?? []
    if (!status.installed || !status.running) {
      loadError.value = status.error || (!status.installed ? '未检测到本机 Orca' : 'Orca 当前未运行')
      return
    }
    if (status.error) {
      loadError.value = status.error
    }
    const remembered = bots.value.find((bot) => bot.id === selectedBotId.value && !bot.paused)
    const fallback = bots.value.find((bot) => !bot.paused)
    selectedBotId.value = remembered?.id ?? fallback?.id ?? ''
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : '读取本机 Orca 状态失败，请重试。'
  } finally {
    loading.value = false
  }
}

async function launchOrcaAndRetry() {
  const bridge = window.waoOrcaBridge
  if (!bridge || launching.value) return
  launching.value = true
  loadError.value = ''
  try {
    await bridge.openBot({ launchOnly: true })
    await new Promise((resolve) => window.setTimeout(resolve, 1200))
    await fetchBots()
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : '无法打开 Orca，请手动启动后重试。'
  } finally {
    launching.value = false
  }
}

async function copyFallbackPrompt() {
  const text = buildOrcaClipboardFallback(props.payload, {
    instruction: instruction.value,
    includeQuotes: includeQuotes.value,
  })
  await copyText(text, '已复制图文需求提示词')
}

function discardRetry() {
  pendingRetry.value = null
  submitError.value = ''
}

async function submit() {
  const bridge = window.waoOrcaBridge
  if (!bridge || !canSend.value) return
  sending.value = true
  submitError.value = ''
  try {
    let request: OrcaSendRequest
    if (pendingRetry.value) {
      request = {
        ...pendingRetry.value.request,
        retryRequestId: pendingRetry.value.retryRequestId,
        retryHandoffId: pendingRetry.value.retryHandoffId,
        retryStagedFiles: pendingRetry.value.retryStagedFiles,
      }
    } else {
      const bot = selectedBot.value
      if (!bot || bot.paused) {
        submitError.value = '请选择一个未暂停的 Orca Bot。'
        return
      }
      const { subject, body, selectedAttachments } = buildOrcaHandoffMarkdown(props.payload, {
        instruction: instruction.value,
        includeQuotes: includeQuotes.value,
        selectedAttachmentIds: selectedAttachmentIds.value,
        mode: mode.value,
      })
      saveOrcaPrefs(props.memberId, { botId: bot.id, mode: mode.value })
      request = {
        botId: bot.id,
        botName: bot.name,
        mode: mode.value,
        subject,
        body,
        attachments: selectedAttachments,
      }
    }

    const result = await bridge.send(request)
    if (result.ok) {
      pendingRetry.value = null
      emit('sent', result)
      return
    }
    submitError.value = result.error || '发送到 Orca 失败，请重试。'
    if (result.retryable && result.retryRequestId) {
      pendingRetry.value = {
        request: {
          botId: request.botId,
          botName: request.botName,
          mode: request.mode,
          subject: request.subject,
          body: request.body,
          attachments: request.attachments,
        },
        retryRequestId: result.retryRequestId,
        retryHandoffId: result.handoffId,
        retryStagedFiles: result.stagedFiles,
      }
    }
  } catch (error) {
    submitError.value = error instanceof Error ? error.message : '发送到 Orca 失败，请重试。'
  } finally {
    sending.value = false
  }
}

function handleKeydown(event: KeyboardEvent) {
  if (event.isComposing) return
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
    event.preventDefault()
    void submit()
  }
}

onMounted(() => {
  void fetchBots()
})
</script>

<template>
  <SettingsDialogShell
    title="转到 Orca 去实现"
    icon="ri-terminal-box-line"
    width="560px"
    height="auto"
    appearance="compact"
    :close-disabled="sending"
    @close="emit('close')"
  >
    <div class="orca-dialog" @keydown="handleKeydown">
      <div v-if="existingRecord" class="orca-notice" role="status">
        <i class="ri-history-line" aria-hidden="true" />
        <span>
          已于 {{ existingTimeLabel || '此前' }} 转给「{{ existingRecord.botName }}」，仍可再次发送。
        </span>
      </div>

      <p v-if="loading" class="orca-state" role="status">
        <i class="ri-loader-4-line" aria-hidden="true" /> 正在连接本机 Orca…
      </p>

      <div v-else-if="!installed" class="orca-alert" role="alert">
        <p>{{ loadError || '未检测到本机 Orca，请先安装官方 Orca 桌面端。' }}</p>
        <div class="orca-alert-actions">
          <WaoButton @click="copyFallbackPrompt">复制提示词</WaoButton>
          <WaoButton @click="fetchBots">重新检测</WaoButton>
        </div>
      </div>

      <div v-else-if="!running" class="orca-alert" role="alert">
        <p>{{ loadError || 'Orca 当前未运行，请先打开 Orca 后重试。' }}</p>
        <div class="orca-alert-actions">
          <WaoButton variant="primary" :loading="launching" @click="launchOrcaAndRetry">
            打开 Orca 并重试
          </WaoButton>
          <WaoButton @click="copyFallbackPrompt">复制提示词</WaoButton>
        </div>
      </div>

      <template v-else>
        <p v-if="loadError" class="orca-error" role="alert">{{ loadError }}</p>

        <div class="orca-field">
          <label for="orca-bot-select">目标 Bot</label>
          <select
            id="orca-bot-select"
            v-model="selectedBotId"
            class="orca-select"
            :disabled="sending || Boolean(pendingRetry) || !bots.length"
          >
            <option v-if="!bots.length" value="">未发现可用 Bot</option>
            <option v-for="bot in bots" :key="bot.id" :value="bot.id" :disabled="bot.paused">
              {{ bot.name }}{{ bot.paused ? '（已暂停）' : '' }}
            </option>
          </select>
          <p v-if="selectedBot?.specialty" class="orca-help">{{ selectedBot.specialty }}</p>
        </div>

        <div class="orca-field">
          <span class="orca-label">投递落点</span>
          <div class="orca-mode-group" role="radiogroup" aria-label="投递落点">
            <button
              type="button"
              class="orca-mode-btn"
              :class="{ active: mode === 'home' }"
              role="radio"
              :aria-checked="mode === 'home'"
              :disabled="sending || Boolean(pendingRetry)"
              @click="mode = 'home'"
            >
              主对话（推荐）
            </button>
            <button
              type="button"
              class="orca-mode-btn"
              :class="{ active: mode === 'new_chat' }"
              role="radio"
              :aria-checked="mode === 'new_chat'"
              :disabled="sending || Boolean(pendingRetry)"
              @click="mode = 'new_chat'"
            >
              新建独立对话
            </button>
          </div>
          <p class="orca-help">
            {{
              mode === 'home'
                ? '作为普通消息发到目标 Bot 主对话，保留连续上下文。'
                : '在目标 Bot 下新建独立对话，不打断当前主对话。'
            }}
          </p>
        </div>

        <div class="orca-field">
          <label for="orca-instruction">补充指令（可选）</label>
          <textarea
            id="orca-instruction"
            v-model="instruction"
            class="orca-textarea"
            rows="2"
            autofocus
            :disabled="sending || Boolean(pendingRetry)"
            placeholder="例如：先排查原因出方案，暂不改代码（⌘Enter 发送）"
          />
        </div>

        <div class="orca-preview">
          <div class="orca-preview-head">
            <strong>附带内容</strong>
            <label v-if="payload.quotes.length" class="orca-quote-toggle">
              <input
                v-model="includeQuotes"
                type="checkbox"
                :disabled="sending || Boolean(pendingRetry)"
              />
              包含引用上下文
            </label>
          </div>
          <p class="orca-preview-text">{{ textPreview }}</p>

          <div v-if="visibleAttachments.length" class="orca-attachments">
            <label
              v-for="att in visibleAttachments"
              :key="att.id"
              class="orca-att-item"
              :class="{ disabled: !att.selectable }"
            >
              <input
                type="checkbox"
                :checked="att.selectable && selectedAttachmentIds.includes(att.id)"
                :disabled="!att.selectable || sending || Boolean(pendingRetry)"
                @change="toggleAttachment(att.id, ($event.target as HTMLInputElement).checked)"
              />
              <img
                v-if="att.isImage"
                class="orca-att-thumb"
                :src="imagePreviewSrc(att.path)"
                :alt="att.fileName"
              />
              <i v-else class="ri-file-line orca-att-icon" aria-hidden="true" />
              <span class="orca-att-meta">
                <span class="orca-att-name">{{ att.marker }} {{ att.fileName }}</span>
                <small v-if="att.disabledReason" class="orca-att-reason">{{
                  att.disabledReason
                }}</small>
              </span>
            </label>
          </div>
        </div>

        <p v-if="submitError" class="orca-error" role="alert">{{ submitError }}</p>
      </template>
    </div>

    <template #footer>
      <div class="orca-footer">
        <WaoButton v-if="pendingRetry" :disabled="sending" @click="discardRetry">
          放弃重试
        </WaoButton>
        <WaoButton :disabled="sending" @click="emit('close')">取消</WaoButton>
        <WaoButton
          v-if="installed && running"
          variant="primary"
          :disabled="!canSend"
          :loading="sending"
          @click="submit"
        >
          {{
            sending
              ? '发送中…'
              : pendingRetry
                ? '安全重试（不重复发送）'
                : '发送到 Orca（⌘Enter）'
          }}
        </WaoButton>
      </div>
    </template>
  </SettingsDialogShell>
</template>

<style scoped>
.orca-dialog {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-2);
  padding: 0 var(--wao-space-3) var(--wao-space-2);
  color: var(--wao-text);
  font-size: var(--wao-font-body);
}

.orca-notice {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  padding: var(--wao-space-1) 12px;
  border: 1px solid var(--wao-primary-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-primary-tint);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-help);
}

.orca-state {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  margin: 0;
  padding: var(--wao-space-2) 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-body);
}

.orca-alert {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-1);
  padding: 12px var(--wao-space-2);
  border: 1px solid var(--wao-warning-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
  font-size: var(--wao-font-body);
}

.orca-alert p {
  margin: 0;
}

.orca-alert-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--wao-space-1);
}

.orca-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.orca-field label,
.orca-label {
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text-2);
}

.orca-select,
.orca-textarea {
  box-sizing: border-box;
  width: 100%;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font-family: inherit;
  font-size: var(--wao-font-body);
  line-height: var(--wao-line-body);
}

.orca-select {
  min-height: var(--wao-control-height);
  padding: 0 12px;
}

.orca-textarea {
  padding: var(--wao-space-1) 12px;
  resize: vertical;
  min-height: 68px;
}

.orca-select:focus-visible,
.orca-textarea:focus-visible,
.orca-mode-btn:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
}

.orca-mode-group {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--wao-space-1);
}

.orca-mode-btn {
  min-height: 36px;
  padding: 6px 12px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-family: inherit;
  font-size: var(--wao-font-help);
  cursor: pointer;
}

.orca-mode-btn.active {
  border-color: var(--wao-primary);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-weight: var(--wao-weight-heading);
}

.orca-mode-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.orca-help {
  margin: 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  line-height: 1.5;
}

.orca-preview {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-1);
  padding: 12px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-sub);
}

.orca-preview-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  font-size: var(--wao-font-help);
  color: var(--wao-text-2);
}

.orca-quote-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  cursor: pointer;
}

.orca-preview-text {
  margin: 0;
  max-height: 112px;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: var(--wao-font-help);
  line-height: 1.55;
  color: var(--wao-text);
}

.orca-attachments {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.orca-att-item {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  padding: 6px var(--wao-space-1);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  cursor: pointer;
}

.orca-att-item.disabled {
  opacity: 0.65;
  cursor: not-allowed;
}

.orca-att-thumb {
  width: 40px;
  height: 40px;
  flex-shrink: 0;
  object-fit: cover;
  border-radius: var(--wao-radius-checkbox);
  border: 1px solid var(--wao-line);
}

.orca-att-icon {
  flex-shrink: 0;
  color: var(--wao-text-3);
}

.orca-att-meta {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.orca-att-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--wao-font-help);
  color: var(--wao-text);
}

.orca-att-reason {
  font-size: var(--wao-font-caption);
  color: var(--wao-warning-strong);
}

.orca-error {
  margin: 0;
  padding: var(--wao-space-1) 12px;
  border: 1px solid var(--wao-danger-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-help);
  overflow-wrap: anywhere;
}

.orca-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--wao-space-1);
  flex-wrap: wrap;
}

@media (max-width: 650px) {
  .orca-dialog {
    padding: 0 var(--wao-space-2) var(--wao-space-2);
  }
}
</style>
