<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import {
  createTopic,
  type CreateTopicRequest,
  type Message,
  type OrcaTriggerPolicy,
  type Room,
  type TopicDetailDto,
  type TopicVisibility,
} from '@/api/conversations'
import { fetchOrcaNodes, type OrcaNode } from '@/api/orcaRelay'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import type { OrcaBotInfo } from '@/utils/desktopHost'

const props = defineProps<{
  parentRoom?: Room | null
  parentRoomTitle?: string
  sourceMessages?: Message[]
  selectedAttachments?: string[]
  includeQuotes?: boolean
}>()

const emit = defineEmits<{
  close: []
  created: [detail: TopicDetailDto]
}>()

const isFromSource = computed(() => Boolean(props.parentRoom?.id))

function deriveDefaultTitle(): string {
  const first = props.sourceMessages?.find((m) => m.body?.trim())
  if (!first) return ''
  const singleLine = first.body.replace(/\s+/g, ' ').trim()
  return Array.from(singleLine).slice(0, 36).join('')
}

const title = ref(deriveDefaultTitle())
const initialMessage = ref('')
const visibility = ref<TopicVisibility>(isFromSource.value ? 'shared' : 'private')
const orcaTriggerPolicy = ref<OrcaTriggerPolicy>('owner_only')
const orcaAutoDispatch = ref(true)
const selectedBotId = ref('')
const selectedNodeId = ref('')
const bots = ref<OrcaBotInfo[]>([])
const nodes = ref<OrcaNode[]>([])
const loadingBots = ref(false)
const submitting = ref(false)
const submitError = ref('')
const nonce = ref(generateNonce())

function generateNonce(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().replace(/-/g, '')
  }
  return `topic_${Date.now().toString(16)}${Math.random().toString(16).slice(2, 14)}`
}

const selectedBot = computed(() => bots.value.find((b) => b.id === selectedBotId.value))
const sourceSeqs = computed(() =>
  (props.sourceMessages ?? [])
    .map((m) => m.seq)
    .filter((seq) => Number.isInteger(seq) && seq > 0)
    .sort((a, b) => a - b),
)
const sourcePreview = computed(() =>
  (props.sourceMessages ?? [])
    .map((m) => `${m.author}：${m.body?.trim() || (m.fileName ? `[${m.fileName}]` : '（附件消息）')}`)
    .join('\n'),
)
const canSubmit = computed(() => {
  if (submitting.value) return false
  if (isFromSource.value) return true
  return Boolean(title.value.trim() || initialMessage.value.trim())
})

async function loadOrcaBots() {
  loadingBots.value = true
  try {
    if (window.waoOrcaBridge?.listBots) {
      const status = await window.waoOrcaBridge.listBots()
      bots.value = (status.bots ?? []).filter((b) => !b.paused)
      return
    }
    const resp = await fetchOrcaNodes()
    nodes.value = resp.nodes ?? []
    const bestNode =
      nodes.value.find((n) => n.onlineState === 'online' && n.bots.some((b) => !b.paused)) ??
      nodes.value.find((n) => n.bots.some((b) => !b.paused)) ??
      nodes.value[0]
    selectedNodeId.value = bestNode?.deviceId ?? ''
    bots.value = (bestNode?.bots ?? [])
      .filter((b) => !b.paused)
      .map((b) => ({ ...b, chatCount: b.hasHomeChat ? 1 : 0 }))
  } catch {
    bots.value = []
  } finally {
    loadingBots.value = false
  }
}

async function submit() {
  if (!canSubmit.value) return
  submitting.value = true
  submitError.value = ''
  try {
    const bot = selectedBot.value
    const payload: CreateTopicRequest = {
      nonce: nonce.value,
      title: title.value.trim() || undefined,
      parentRoomId: props.parentRoom?.id ?? undefined,
      sourceSeqs: sourceSeqs.value.length ? sourceSeqs.value : undefined,
      visibility: visibility.value,
      initialMessage: initialMessage.value.trim() || undefined,
      orcaBotId: bot?.id || undefined,
      orcaBotName: bot?.name || undefined,
      orcaNodeId: bot && selectedNodeId.value ? selectedNodeId.value : undefined,
      orcaAutoDispatch: bot ? orcaAutoDispatch.value : false,
      orcaTriggerPolicy: orcaTriggerPolicy.value,
      includeQuotes: props.includeQuotes ?? true,
      selectedAttachments: props.selectedAttachments?.length ? props.selectedAttachments : undefined,
    }
    const detail = await createTopic(payload)
    emit('created', detail)
  } catch (error) {
    const err = error as { response?: { data?: { message?: string } }; message?: string }
    submitError.value = err?.response?.data?.message || err?.message || '创建话题失败，请重试。'
  } finally {
    submitting.value = false
  }
}

onMounted(() => {
  void loadOrcaBots()
})
</script>

<template>
  <SettingsDialogShell
    :title="isFromSource ? '开启话题' : '新建话题'"
    :subtitle="isFromSource ? `源自 ${parentRoomTitle || parentRoom?.title || '原会话'}` : '创建独立专题讨论，可选关联本机 Orca Bot 持续跟进'"
    max-width="540px"
    aria-label="话题创建弹窗"
    @close="emit('close')"
  >
    <div class="topic-dialog-body">
      <div v-if="isFromSource && sourcePreview" class="topic-source-preview">
        <div class="topic-field-label">来源消息（{{ sourceSeqs.length }} 条）</div>
        <pre class="topic-source-text">{{ sourcePreview }}</pre>
      </div>

      <label class="topic-field">
        <span class="topic-field-label">话题标题</span>
        <input
          v-model="title"
          type="text"
          class="topic-input"
          maxlength="80"
          :placeholder="isFromSource ? '留空将自动截取首句前 36 字' : '输入话题主题，例如：修复登录页样式'"
          :disabled="submitting"
        />
      </label>

      <label class="topic-field">
        <span class="topic-field-label">{{ isFromSource ? '补充说明（可选）' : '首条说明（可选）' }}</span>
        <textarea
          v-model="initialMessage"
          class="topic-textarea"
          rows="3"
          maxlength="2000"
          placeholder="补充背景、目标或对 Orca Bot 的首轮指令"
          :disabled="submitting"
        />
      </label>

      <div class="topic-field">
        <span class="topic-field-label">可见范围</span>
        <div class="topic-vis-group" role="radiogroup" aria-label="可见范围">
          <button
            v-if="isFromSource"
            type="button"
            class="topic-vis-btn"
            :class="{ active: visibility === 'shared' }"
            role="radio"
            :aria-checked="visibility === 'shared'"
            :disabled="submitting"
            @click="visibility = 'shared'"
          >
            <i class="ri-group-line" aria-hidden="true" />
            原会话成员共享
          </button>
          <button
            type="button"
            class="topic-vis-btn"
            :class="{ active: visibility === 'private' }"
            role="radio"
            :aria-checked="visibility === 'private'"
            :disabled="submitting"
            @click="visibility = 'private'"
          >
            <i class="ri-lock-line" aria-hidden="true" />
            仅自己可见
          </button>
        </div>
      </div>

      <label class="topic-field">
        <span class="topic-field-label">关联 Orca Bot（可选）</span>
        <select
          v-model="selectedBotId"
          class="topic-select"
          :disabled="submitting || loadingBots"
          aria-label="关联 Orca Bot"
        >
          <option value="">不关联（纯话题讨论）</option>
          <option v-for="bot in bots" :key="bot.id" :value="bot.id">
            {{ bot.name }}（{{ bot.agent }}）
          </option>
        </select>
        <span v-if="selectedBot" class="topic-hint">
          默认唤醒策略：仅属主触发（其他人发言不会直接唤醒本机 Orca），可在话题顶栏随时调整。
        </span>
      </label>

      <p v-if="submitError" class="topic-error" role="alert">{{ submitError }}</p>
    </div>

    <template #footer>
      <div class="topic-dialog-footer">
        <WaoButton variant="ghost" :disabled="submitting" @click="emit('close')">取消</WaoButton>
        <WaoButton variant="primary" :loading="submitting" :disabled="!canSubmit" @click="submit">
          {{ isFromSource ? '开启话题' : '新建话题' }}
        </WaoButton>
      </div>
    </template>
  </SettingsDialogShell>
</template>

<style scoped>
.topic-dialog-body {
  display: grid;
  gap: var(--wao-space-2);
}
.topic-source-preview {
  display: grid;
  gap: 6px;
  padding: var(--wao-space-1) 12px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
}
.topic-source-text {
  margin: 0;
  max-height: 96px;
  overflow: auto;
  font-family: inherit;
  font-size: var(--wao-font-help);
  line-height: 1.5;
  color: var(--wao-text-2);
  white-space: pre-wrap;
  word-break: break-word;
}
.topic-field {
  display: grid;
  gap: 6px;
}
.topic-field-label {
  font-size: var(--wao-font-help);
  font-weight: 600;
  color: var(--wao-text-2);
}
.topic-input,
.topic-textarea,
.topic-select {
  width: 100%;
  box-sizing: border-box;
  padding: 8px 12px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font-family: inherit;
  font-size: var(--wao-font-body);
  line-height: 1.5;
}
.topic-input,
.topic-select {
  min-height: var(--wao-control-height);
}
.topic-textarea {
  resize: vertical;
}
.topic-input:focus,
.topic-textarea:focus,
.topic-select:focus {
  outline: 2px solid var(--wao-primary);
  outline-offset: -1px;
}
.topic-vis-group {
  display: flex;
  flex-wrap: wrap;
  gap: var(--wao-space-1);
}
.topic-vis-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 36px;
  padding: 0 12px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-family: inherit;
  font-size: var(--wao-font-help);
  cursor: pointer;
}
.topic-vis-btn.active {
  border-color: var(--wao-primary);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-weight: 600;
}
.topic-hint {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  line-height: 1.5;
}
.topic-error {
  margin: 0;
  padding: var(--wao-space-1) 12px;
  border: 1px solid var(--wao-danger-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-help);
}
.topic-dialog-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--wao-space-1);
}
</style>
