<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import {
  createTopic,
  type MessageConversion,
  type TopicDetailDto,
  type TopicVisibility,
} from '@/api/conversations'
import {
  aggregateOrcaBots,
  cancelOrcaDispatch,
  createOrcaDispatch,
  fetchOrcaNodes,
  formatOrcaPlatformLabel,
  generateOrcaClientRequestId,
  listOrcaDispatches,
  ORCA_NODE_STATE_LABELS,
  type CreateOrcaDispatchResponse,
  type OrcaAggregatedBot,
  type OrcaDispatch,
  type OrcaNode,
} from '@/api/orcaRelay'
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
  sharedConversions?: MessageConversion[]
  resolveImageSrc?: (rawUrl: string) => string
}>()

const emit = defineEmits<{
  close: []
  sent: [result: OrcaSendResult]
  dispatched: [result: CreateOrcaDispatchResponse]
  'topic-created': [detail: TopicDetailDto]
  cancelled: [seqs: number[]]
}>()

const MAX_INSTRUCTION_CHARS = 2000
const STATUS_LABELS: Record<string, string> = {
  queued: '已排队',
  running: '执行中',
  succeeded: '已完成',
  failed: '执行失败',
}
const NODE_STATE_LABELS = ORCA_NODE_STATE_LABELS

const isRemoteMode = computed(() => !window.waoOrcaBridge)
const savedPrefs = loadOrcaPrefs(props.memberId)
const loading = ref(true)
const launching = ref(false)
const sending = ref(false)
const installed = ref(true)
const running = ref(true)
const loadError = ref('')
const submitError = ref('')
const bots = ref<OrcaBotInfo[]>([])
const nodes = ref<OrcaNode[]>([])
const selectedNodeId = ref('')
const queuedDispatches = ref<OrcaDispatch[]>([])
const cancellingDispatchId = ref('')
const remoteClientRequestId = ref(generateOrcaClientRequestId())
const selectedBotId = ref(savedPrefs.botId)
const mode = ref<OrcaSendMode>(savedPrefs.mode)
const createTrackingTopic = ref(true)
const topicVisibility = ref<TopicVisibility>(props.payload.roomId ? 'shared' : 'private')
const topicTitle = ref('')
const topicNonce = ref(generateOrcaClientRequestId())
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

const aggregatedBots = computed<OrcaAggregatedBot[]>(() => aggregateOrcaBots(nodes.value))
const selectedNode = computed(() => nodes.value.find((node) => node.deviceId === selectedNodeId.value))
const selectedAggregatedBot = computed(() =>
  aggregatedBots.value.find((entry) => entry.bot.id === selectedBotId.value),
)
const selectedBot = computed<OrcaBotInfo | undefined>(() => {
  if (!isRemoteMode.value) {
    return bots.value.find((bot) => bot.id === selectedBotId.value)
  }
  const onNode = selectedNode.value?.bots.find((bot) => bot.id === selectedBotId.value)
  const raw = onNode ?? selectedAggregatedBot.value?.bot
  return raw ? { ...raw, chatCount: raw.hasHomeChat ? 1 : 0 } : undefined
})
const hasRemoteSelectableBots = computed(() => aggregatedBots.value.length > 0)
const visibleAttachments = computed(() =>
  props.payload.attachments.filter((att) => !att.isQuote || includeQuotes.value),
)
const textPreview = computed(() =>
  props.payload.messages
    .map((m) => m.textWithMarkers || '（仅附件消息）')
    .join('\n')
    .trim(),
)
const previewHeading = computed(() => {
  if (props.payload.messages.length <= 1) return '附带内容'
  const attCount = visibleAttachments.value.length
  return attCount > 0
    ? `已选 ${props.payload.messages.length} 条消息 · ${attCount} 个附件`
    : `已选 ${props.payload.messages.length} 条消息`
})
const sharedOrcaItems = computed(() =>
  (props.sharedConversions ?? []).filter((item) => item.kind === 'orca' && item.status !== 'revoked'),
)
const sharedNoticeText = computed(() => {
  const list = sharedOrcaItems.value
  if (!list.length) return ''
  if (list.length === 1) {
    const one = list[0]!
    const state = STATUS_LABELS[one.status] || one.status
    const label = one.meta?.label ? `「${one.meta.label}」` : 'Orca'
    return `${one.creatorName} 已将此内容转给 ${label}（${state}），仍可再次发送。`
  }
  const latest = list[list.length - 1]!
  const state = STATUS_LABELS[latest.status] || latest.status
  return `所选消息已有 ${list.length} 条 Orca 转交记录（最新：${latest.creatorName} · ${state}），仍可再次发送。`
})
const existingTimeLabel = computed(() => {
  if (!props.existingRecord?.sentAt) return ''
  const date = new Date(props.existingRecord.sentAt)
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
})
const nodeStatusText = computed(() => {
  const node = selectedNode.value
  if (!node) return ''
  const platform = formatOrcaPlatformLabel(node.platform)
  if (node.onlineState === 'online') {
    return `「${node.deviceLabel}」（${platform}）在线 · 预计数秒内自动投递`
  }
  if (node.onlineState === 'sleeping_or_stale') {
    return `「${node.deviceLabel}」（${platform}）可能休眠 · 提交后排队等待认领（12h 内有效）`
  }
  return `「${node.deviceLabel}」（${platform}）当前离线 · 提交后排队等待上线自动执行（12h 内有效，认领前可取消）`
})
const canSend = computed(() => {
  if (loading.value || sending.value || !installed.value || !running.value) return false
  if (!isRemoteMode.value && pendingRetry.value) return true
  const bot = selectedBot.value
  if (!bot || bot.paused) return false
  if (isRemoteMode.value) {
    const node = selectedNode.value
    if (!node) return false
    return node.bots.some((item) => item.id === bot.id && !item.paused)
  }
  return true
})

function formatShortTime(value?: string): string {
  if (!value) return ''
  return value.replace('T', ' ').slice(5, 16)
}

function remoteBotOptionLabel(entry: OrcaAggregatedBot): string {
  const host = entry.preferredNode
  if (entry.bot.paused) {
    return `${entry.bot.name}（已暂停 · ${host.deviceLabel}）`
  }
  return `${entry.bot.name}（${host.deviceLabel} · ${NODE_STATE_LABELS[host.onlineState]}）`
}

function remoteNodeOptionLabel(node: OrcaNode): string {
  return `${node.deviceLabel} · ${formatOrcaPlatformLabel(node.platform)}（${NODE_STATE_LABELS[node.onlineState]}）`
}

function handleBotSelectChange(event: Event) {
  const nextBotId = (event.target as HTMLSelectElement).value
  selectedBotId.value = nextBotId
  if (!isRemoteMode.value) return
  const entry = aggregatedBots.value.find((item) => item.bot.id === nextBotId)
  if (entry) {
    selectedNodeId.value = entry.preferredNode.deviceId
  }
}

function handleNodeSelectChange(event: Event) {
  const nextNodeId = (event.target as HTMLSelectElement).value
  selectedNodeId.value = nextNodeId
  if (!isRemoteMode.value) return
  const node = nodes.value.find((item) => item.deviceId === nextNodeId)
  if (!node) return
  const stillHosted = node.bots.some((item) => item.id === selectedBotId.value && !item.paused)
  if (!stillHosted) {
    const fallback = node.bots.find((item) => !item.paused)
    selectedBotId.value = fallback?.id ?? ''
  }
}

watch(
  [
    selectedNodeId,
    selectedBotId,
    mode,
    createTrackingTopic,
    topicVisibility,
    topicTitle,
    instruction,
    includeQuotes,
    selectedAttachmentIds,
  ],
  () => {
    if (isRemoteMode.value) {
      remoteClientRequestId.value = generateOrcaClientRequestId()
    }
    topicNonce.value = generateOrcaClientRequestId()
  },
  { deep: true },
)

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

function pickDefaultNode(list: OrcaNode[]): OrcaNode | undefined {
  return (
    list.find((n) => n.onlineState === 'online' && n.bots.some((b) => !b.paused)) ??
    list.find((n) => n.onlineState === 'online') ??
    list.find((n) => n.onlineState === 'sleeping_or_stale') ??
    list.find((n) => n.onlineState === 'offline') ??
    list[0]
  )
}

async function fetchRemoteNodes() {
  loading.value = true
  loadError.value = ''
  submitError.value = ''
  try {
    const [nodesResult, dispatchesResult] = await Promise.allSettled([
      fetchOrcaNodes(),
      listOrcaDispatches(props.payload.roomId, 10),
    ])
    if (nodesResult.status === 'fulfilled') {
      nodes.value = nodesResult.value.nodes ?? []
    } else {
      const err = nodesResult.reason as { response?: { data?: { message?: string } }; message?: string }
      loadError.value = err?.response?.data?.message || err?.message || '读取执行节点失败，请重试。'
      nodes.value = []
    }
    if (dispatchesResult.status === 'fulfilled') {
      queuedDispatches.value = (dispatchesResult.value ?? []).filter((d) => d.status === 'queued')
    } else {
      queuedDispatches.value = []
    }
    const aggregated = aggregateOrcaBots(nodes.value)
    const currentNode = nodes.value.find((n) => n.deviceId === selectedNodeId.value)
    const keptEntry = aggregated.find((item) => item.bot.id === selectedBotId.value && !item.bot.paused)
    const rememberedEntry = aggregated.find((item) => item.bot.id === savedPrefs.botId && !item.bot.paused)
    const firstActiveEntry = aggregated.find((item) => !item.bot.paused)

    if (keptEntry) {
      selectedBotId.value = keptEntry.bot.id
      selectedNodeId.value =
        currentNode && currentNode.bots.some((b) => b.id === keptEntry.bot.id && !b.paused)
          ? currentNode.deviceId
          : keptEntry.preferredNode.deviceId
    } else if (rememberedEntry) {
      selectedBotId.value = rememberedEntry.bot.id
      selectedNodeId.value = rememberedEntry.preferredNode.deviceId
    } else if (firstActiveEntry) {
      selectedBotId.value = firstActiveEntry.bot.id
      selectedNodeId.value = firstActiveEntry.preferredNode.deviceId
    } else {
      const chosenNode = currentNode ?? pickDefaultNode(nodes.value)
      selectedNodeId.value = chosenNode?.deviceId ?? ''
      selectedBotId.value = chosenNode?.bots[0]?.id ?? ''
    }
    installed.value = nodes.value.length > 0
    running.value = nodes.value.length > 0
    if (!nodes.value.length && !loadError.value) {
      loadError.value = '尚未检测到已注册的执行节点。请先在目标电脑打开 WAO 桌面端或运行 wao relay start。'
    }
  } finally {
    loading.value = false
  }
}

async function fetchBots() {
  const bridge = window.waoOrcaBridge
  if (!bridge) {
    await fetchRemoteNodes()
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

async function cancelQueued(dispatch: OrcaDispatch) {
  if (cancellingDispatchId.value) return
  cancellingDispatchId.value = dispatch.id
  submitError.value = ''
  try {
    await cancelOrcaDispatch(dispatch.id)
    queuedDispatches.value = queuedDispatches.value.filter((item) => item.id !== dispatch.id)
    emit('cancelled', dispatch.seqs)
  } catch (error) {
    const err = error as { response?: { status?: number; data?: { message?: string } }; message?: string }
    submitError.value =
      err?.response?.data?.message ||
      (err?.response?.status === 409 ? '执行节点已开始投递，无法撤回' : err?.message || '取消排队失败，请重试。')
  } finally {
    cancellingDispatchId.value = ''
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

async function submitRemote() {
  const bot = selectedBot.value
  if (!bot || bot.paused) {
    submitError.value = '请选择一个未暂停的 Orca Bot。'
    return
  }
  const trimmedInstruction = instruction.value.trim()
  if (Array.from(trimmedInstruction).length > MAX_INSTRUCTION_CHARS) {
    submitError.value = `补充指令最多 ${MAX_INSTRUCTION_CHARS} 字。`
    return
  }
  const selectedIds = new Set(selectedAttachmentIds.value)
  const selectedAtts = visibleAttachments.value
    .filter((att) => att.selectable && selectedIds.has(att.id))
    .map((att) => att.id)
  sending.value = true
  submitError.value = ''
  try {
    saveOrcaPrefs(props.memberId, { botId: bot.id, mode: mode.value })
    const result = await createOrcaDispatch({
      clientRequestId: remoteClientRequestId.value,
      targetNodeId: selectedNodeId.value || null,
      botId: bot.id,
      botName: bot.name,
      mode: mode.value,
      roomId: props.payload.roomId,
      seqs: props.payload.seqs,
      includeQuotes: includeQuotes.value,
      selectedAttachments: selectedAtts,
      instruction: trimmedInstruction || undefined,
    })
    emit('dispatched', result)
  } catch (error) {
    const err = error as { response?: { data?: { message?: string } }; message?: string }
    submitError.value = err?.response?.data?.message || err?.message || '远程派发失败，请重试。'
  } finally {
    sending.value = false
  }
}

async function submitTopic() {
  const bot = selectedBot.value
  if (!bot || bot.paused) {
    submitError.value = '请选择一个未暂停的 Orca Bot。'
    return
  }
  const trimmedInstruction = instruction.value.trim()
  if (Array.from(trimmedInstruction).length > MAX_INSTRUCTION_CHARS) {
    submitError.value = `补充指令最多 ${MAX_INSTRUCTION_CHARS} 字。`
    return
  }
  const selectedIds = new Set(selectedAttachmentIds.value)
  const selectedAtts = visibleAttachments.value
    .filter((att) => att.selectable && selectedIds.has(att.id))
    .map((att) => att.id)
  sending.value = true
  submitError.value = ''
  try {
    saveOrcaPrefs(props.memberId, { botId: bot.id, mode: mode.value })
    const detail = await createTopic({
      nonce: topicNonce.value,
      title: topicTitle.value.trim() || undefined,
      parentRoomId: props.payload.roomId || undefined,
      sourceSeqs: props.payload.seqs,
      visibility: topicVisibility.value,
      initialMessage: trimmedInstruction || undefined,
      orcaBotId: bot.id,
      orcaBotName: bot.name,
      orcaNodeId: isRemoteMode.value ? selectedNodeId.value || undefined : undefined,
      orcaAutoDispatch: true,
      orcaTriggerPolicy: 'owner_only',
      includeQuotes: includeQuotes.value,
      selectedAttachments: selectedAtts,
    })
    emit('topic-created', detail)
  } catch (error) {
    const err = error as { response?: { data?: { message?: string } }; message?: string }
    submitError.value = err?.response?.data?.message || err?.message || '建立跟踪话题失败，请重试。'
  } finally {
    sending.value = false
  }
}

async function submit() {
  if (!canSend.value) return
  if (createTrackingTopic.value && !pendingRetry.value) {
    await submitTopic()
    return
  }
  const bridge = window.waoOrcaBridge
  if (!bridge) {
    await submitRemote()
    return
  }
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
      <div v-if="sharedNoticeText" class="orca-notice" role="status">
        <i class="ri-history-line" aria-hidden="true" />
        <span>{{ sharedNoticeText }}</span>
      </div>
      <div v-else-if="existingRecord" class="orca-notice" role="status">
        <i class="ri-history-line" aria-hidden="true" />
        <span>
          已于 {{ existingTimeLabel || '此前' }} 转给「{{ existingRecord.botName }}」，仍可再次发送。
        </span>
      </div>

      <p v-if="loading" class="orca-state" role="status">
        <i class="ri-loader-4-line" aria-hidden="true" />
        {{ isRemoteMode ? '正在查询执行节点…' : '正在连接本机 Orca…' }}
      </p>

      <div v-else-if="isRemoteMode && !nodes.length" class="orca-alert" role="alert">
        <p>{{ loadError || '尚未检测到已注册的执行节点。请先在目标电脑打开 WAO 桌面端或运行 wao relay start。' }}</p>
        <div class="orca-alert-actions">
          <WaoButton @click="copyFallbackPrompt">复制提示词</WaoButton>
          <WaoButton @click="fetchBots">重新检测</WaoButton>
        </div>
      </div>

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

        <div
          v-if="isRemoteMode && selectedNode"
          class="orca-node-status"
          :class="`is-${selectedNode.onlineState}`"
          role="status"
        >
          <span class="orca-node-dot" aria-hidden="true" />
          <span>{{ nodeStatusText }}</span>
        </div>

        <div class="orca-field">
          <label for="orca-bot-select">目标 Bot</label>
          <select
            id="orca-bot-select"
            :value="selectedBotId"
            class="orca-select"
            :disabled="
              sending ||
              Boolean(pendingRetry) ||
              (isRemoteMode ? !hasRemoteSelectableBots : !bots.length)
            "
            @change="handleBotSelectChange"
          >
            <template v-if="isRemoteMode">
              <option v-if="!hasRemoteSelectableBots" value="">未发现可用 Bot</option>
              <option
                v-for="entry in aggregatedBots"
                :key="entry.bot.id"
                :value="entry.bot.id"
                :disabled="entry.bot.paused"
              >
                {{ remoteBotOptionLabel(entry) }}
              </option>
            </template>
            <template v-else>
              <option v-if="!bots.length" value="">未发现可用 Bot</option>
              <option v-for="bot in bots" :key="bot.id" :value="bot.id" :disabled="bot.paused">
                {{ bot.name }}{{ bot.paused ? '（已暂停）' : '' }}
              </option>
            </template>
          </select>
          <p v-if="isRemoteMode && selectedNode && selectedBot" class="orca-help">
            将由「{{ selectedNode.deviceLabel }}」（{{ formatOrcaPlatformLabel(selectedNode.platform) }} ·
            {{ NODE_STATE_LABELS[selectedNode.onlineState] }}）执行<template v-if="selectedBot.specialty"> · {{ selectedBot.specialty }}</template>
          </p>
          <p v-else-if="selectedBot?.specialty" class="orca-help">{{ selectedBot.specialty }}</p>
        </div>

        <div v-if="isRemoteMode && nodes.length > 0" class="orca-field">
          <label v-if="nodes.length > 1" for="orca-node-select">执行节点</label>
          <span v-else class="orca-label">执行节点</span>
          <select
            v-if="nodes.length > 1"
            id="orca-node-select"
            :value="selectedNodeId"
            class="orca-select"
            :disabled="sending"
            @change="handleNodeSelectChange"
          >
            <option v-for="node in nodes" :key="node.deviceId" :value="node.deviceId">
              {{ remoteNodeOptionLabel(node) }}
            </option>
          </select>
          <div v-else-if="selectedNode" class="orca-node-readonly" role="group" aria-label="执行节点">
            <span class="orca-node-readonly-name">{{ selectedNode.deviceLabel }}</span>
            <span class="orca-node-badge">{{ formatOrcaPlatformLabel(selectedNode.platform) }}</span>
            <span class="orca-node-badge" :class="`is-${selectedNode.onlineState}`">
              {{ NODE_STATE_LABELS[selectedNode.onlineState] }}
            </span>
          </div>
          <p v-if="nodes.length > 1" class="orca-help">
            切换目标 Bot 会自动联动其在线宿主机，也可手动指定其他执行节点。
          </p>
        </div>

        <div class="orca-topic-toggle-card">
          <label class="orca-topic-check">
            <input
              v-model="createTrackingTopic"
              type="checkbox"
              :disabled="sending || Boolean(pendingRetry)"
            />
            <span>同时在消息列表建立跟踪话题（支持 Bot 自动回写与持续追问）</span>
          </label>
          <div v-if="createTrackingTopic" class="orca-topic-options">
            <input
              v-model="topicTitle"
              type="text"
              class="orca-input"
              maxlength="80"
              :disabled="sending"
              placeholder="话题标题（可选，留空自动取首句前 36 字）"
              aria-label="话题标题"
            />
            <div class="orca-topic-vis-row">
              <span class="orca-help">可见范围：</span>
              <button
                v-if="payload.roomId"
                type="button"
                class="orca-vis-chip"
                :class="{ active: topicVisibility === 'shared' }"
                :aria-pressed="topicVisibility === 'shared'"
                :disabled="sending"
                @click="topicVisibility = 'shared'"
              >
                原会话成员共享
              </button>
              <button
                type="button"
                class="orca-vis-chip"
                :class="{ active: topicVisibility === 'private' }"
                :aria-pressed="topicVisibility === 'private'"
                :disabled="sending"
                @click="topicVisibility = 'private'"
              >
                仅自己可见
              </button>
            </div>
            <p class="orca-help">
              默认仅属主发言会唤醒本机 Orca（owner_only），可在话题顶栏随时调整。
            </p>
          </div>
        </div>

        <div v-if="!createTrackingTopic" class="orca-field">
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
            :maxlength="MAX_INSTRUCTION_CHARS"
            :disabled="sending || Boolean(pendingRetry)"
            placeholder="例如：先排查原因出方案，暂不改代码（⌘Enter 发送）"
          />
        </div>

        <div class="orca-preview">
          <div class="orca-preview-head">
            <strong>{{ previewHeading }}</strong>
            <label v-if="payload.quotes.length" class="orca-quote-toggle">
              <input
                v-model="includeQuotes"
                type="checkbox"
                :disabled="sending || Boolean(pendingRetry)"
              />
              包含引用上下文
            </label>
          </div>
          <ul v-if="payload.messages.length > 1" class="orca-preview-list">
            <li v-for="item in payload.messages" :key="item.seq" class="orca-preview-item">
              <div class="orca-preview-meta">
                <span>[#{{ item.seq }}] {{ item.author }}</span>
                <time v-if="item.createdAt">{{ formatShortTime(item.createdAt) }}</time>
              </div>
              <p class="orca-preview-item-body">{{ item.textWithMarkers || '（仅附件消息）' }}</p>
            </li>
          </ul>
          <p v-else class="orca-preview-text">{{ textPreview }}</p>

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

        <div v-if="isRemoteMode && queuedDispatches.length" class="orca-queue">
          <strong class="orca-queue-head">本会话排队中（{{ queuedDispatches.length }}）</strong>
          <div v-for="job in queuedDispatches" :key="job.id" class="orca-queue-item">
            <span class="orca-queue-meta">
              {{ job.botName }} · {{ job.seqs.length }} 条消息
            </span>
            <WaoButton
              size="small"
              :loading="cancellingDispatchId === job.id"
              :disabled="sending"
              @click="cancelQueued(job)"
            >
              取消排队
            </WaoButton>
          </div>
        </div>

        <p v-if="submitError" class="orca-error" role="alert">{{ submitError }}</p>
      </template>
    </div>

    <template #footer>
      <div class="orca-footer">
        <WaoButton v-if="!isRemoteMode && pendingRetry" :disabled="sending" @click="discardRetry">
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
            createTrackingTopic
              ? sending
                ? '创建中…'
                : '建立话题并转交 Orca（⌘Enter）'
              : isRemoteMode
                ? sending
                  ? '提交中…'
                  : selectedNode?.onlineState === 'online'
                    ? '远程发送到 Orca（⌘Enter）'
                    : '提交排队等待上线（⌘Enter）'
                : sending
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
.orca-input,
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

.orca-input {
  min-height: 36px;
  padding: 0 10px;
}

.orca-topic-toggle-card {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-1);
  padding: var(--wao-space-1) 12px;
  border: 1px solid var(--wao-primary-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-primary-tint);
}

.orca-topic-check {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
  cursor: pointer;
}

.orca-topic-options {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 2px;
}

.orca-topic-vis-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.orca-vis-chip {
  min-height: 26px;
  padding: 2px 10px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-family: inherit;
  font-size: var(--wao-font-caption);
  cursor: pointer;
}

.orca-vis-chip.active {
  border-color: var(--wao-primary);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-weight: 600;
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

.orca-node-status {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  padding: var(--wao-space-1) 12px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
}

.orca-node-status.is-online {
  border-color: var(--wao-success-line);
  background: var(--wao-success-bg);
  color: var(--wao-success-strong);
}

.orca-node-status.is-sleeping_or_stale,
.orca-node-status.is-offline {
  border-color: var(--wao-warning-line);
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
}

.orca-node-dot {
  width: 8px;
  height: 8px;
  flex-shrink: 0;
  border-radius: var(--wao-radius-pill);
  background: currentColor;
}

.orca-node-readonly {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--wao-space-1);
  min-height: var(--wao-control-height);
  padding: 6px 12px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text);
  font-size: var(--wao-font-body);
}

.orca-node-readonly-name {
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
}

.orca-node-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px var(--wao-space-1);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  line-height: 1.4;
}

.orca-node-badge.is-online {
  border-color: var(--wao-success-line);
  background: var(--wao-success-bg);
  color: var(--wao-success-strong);
}

.orca-node-badge.is-sleeping_or_stale,
.orca-node-badge.is-offline {
  border-color: var(--wao-warning-line);
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
}

.orca-preview-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 156px;
  margin: 0;
  padding: 0;
  overflow: auto;
  list-style: none;
}

.orca-preview-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px var(--wao-space-1);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
}

.orca-preview-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}

.orca-preview-item-body {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: var(--wao-font-help);
  line-height: 1.5;
  color: var(--wao-text);
}

.orca-queue {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: var(--wao-space-1) 12px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
}

.orca-queue-head {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-2);
}

.orca-queue-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
}

.orca-queue-meta {
  font-size: var(--wao-font-help);
  color: var(--wao-text-2);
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
