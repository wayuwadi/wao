<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import type { MessageConversion } from '@/api/conversations'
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
  type OrcaNodeOnlineState,
} from '@/api/orcaRelay'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoPopover from '@/components/ui/WaoPopover.vue'
import { copyText } from '@/utils/clipboard'
import {
  buildOrcaClipboardFallback,
  buildOrcaHandoffMarkdown,
  formatOrcaDispatchError,
  loadOrcaPrefs,
  MAX_ORCA_ATTACHMENTS,
  ORCA_ATTACHMENT_WARN_THRESHOLD,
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
const instruction = ref('')
const includeQuotes = ref(props.payload.quotes.length > 0)
const selectedAttachmentIds = ref<string[]>(
  props.payload.attachments.filter((att) => att.selectable).map((att) => att.id),
)

const botTriggerRef = ref<HTMLButtonElement | null>(null)
const botListRef = ref<HTMLElement | null>(null)
const botMenuOpen = ref(false)
const botMenuWidth = ref('480px')
const botListboxId = `orca-bot-list-${useId()}`

const nodeTriggerRef = ref<HTMLButtonElement | null>(null)
const nodeListRef = ref<HTMLElement | null>(null)
const nodeMenuOpen = ref(false)
const nodeMenuWidth = ref('480px')
const nodeListboxId = `orca-node-list-${useId()}`

const previewListRef = ref<HTMLElement | null>(null)
const previewHasMoreBelow = ref(false)

function isApplePlatform(): boolean {
  if (typeof navigator === 'undefined') return false
  const platform =
    (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ||
    navigator.platform ||
    navigator.userAgent ||
    ''
  return /mac|iphone|ipad|ipod/i.test(platform)
}

const submitShortcutLabel = computed(() => (isApplePlatform() ? '⌘↵' : 'Ctrl+↵'))

function syncPreviewOverflow() {
  const el = previewListRef.value
  if (!el) {
    previewHasMoreBelow.value = false
    return
  }
  previewHasMoreBelow.value = el.scrollHeight - el.scrollTop - el.clientHeight > 4
}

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
const botSelectDisabled = computed(
  () =>
    sending.value ||
    Boolean(pendingRetry.value) ||
    (isRemoteMode.value ? !hasRemoteSelectableBots.value : !bots.value.length),
)
const instructionCount = computed(() => Array.from(instruction.value).length)
const visibleAttachments = computed(() =>
  props.payload.attachments.filter((att) => !att.isQuote || includeQuotes.value),
)
const selectedSelectableAttachmentCount = computed(() => {
  const selectedSet = new Set(selectedAttachmentIds.value)
  return visibleAttachments.value.filter((att) => att.selectable && selectedSet.has(att.id)).length
})
const isAttachmentOverLimit = computed(
  () => selectedSelectableAttachmentCount.value > MAX_ORCA_ATTACHMENTS,
)
const isAttachmentNearLimit = computed(
  () =>
    selectedSelectableAttachmentCount.value >= ORCA_ATTACHMENT_WARN_THRESHOLD &&
    selectedSelectableAttachmentCount.value <= MAX_ORCA_ATTACHMENTS,
)
const attachmentLimitNotice = computed(() => {
  const count = selectedSelectableAttachmentCount.value
  if (count > MAX_ORCA_ATTACHMENTS) {
    return `附件数量超限（最多 ${MAX_ORCA_ATTACHMENTS} 个，当前 ${count} 个），请减少勾选后重试。`
  }
  if (count >= ORCA_ATTACHMENT_WARN_THRESHOLD) {
    return `已接近单次 ${MAX_ORCA_ATTACHMENTS} 个附件上限（当前 ${count} 个），附件较多时传输耗时可能略长。`
  }
  return ''
})
const singleMessage = computed(() =>
  props.payload.messages.length === 1 ? props.payload.messages[0] : null,
)
const textPreview = computed(() =>
  props.payload.messages
    .map((m) => m.textWithMarkers || '（仅附件消息）')
    .join('\n')
    .trim(),
)
const previewHeading = computed(() => {
  if (props.payload.messages.length <= 1) {
    return props.payload.roomTitle ? `附带内容 · ${props.payload.roomTitle}` : '附带内容'
  }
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
const nodeStatusHeadline = computed(() => {
  const node = selectedNode.value
  if (!node) return ''
  if (node.onlineState === 'online') return '在线直连'
  if (node.onlineState === 'sleeping_or_stale') return '节点可能休眠'
  return '当前离线排队'
})
const nodeStatusHint = computed(() => {
  const node = selectedNode.value
  if (!node) return ''
  if (node.onlineState === 'online') return '预计数秒内自动投递'
  if (node.onlineState === 'sleeping_or_stale') return '排队等待认领 · 12h 内有效'
  return '上线后自动执行 · 12h 内有效，认领前可取消'
})
const hasExecutionNodeField = computed(() => isRemoteMode.value && nodes.value.length > 0)
const selectedBotTriggerPill = computed(() => {
  if (!selectedBot.value) return ''
  if (selectedBot.value.paused) return '已暂停'
  if (hasExecutionNodeField.value) return ''
  return selectedBot.value.agent || ''
})
const canSend = computed(() => {
  if (loading.value || sending.value || !installed.value || !running.value) return false
  if (isAttachmentOverLimit.value) return false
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
const submitLabel = computed(() => {
  if (isRemoteMode.value) {
    if (sending.value) return '提交中…'
    return selectedNode.value?.onlineState === 'online' ? '远程发送到 Orca' : '提交排队等待上线'
  }
  if (sending.value) return '发送中…'
  if (pendingRetry.value) return '安全重试（不重复发送）'
  return '发送到 Orca'
})

function formatShortTime(value?: string): string {
  if (!value) return ''
  return value.replace('T', ' ').slice(5, 16)
}

function platformIconClass(platform?: string | null): string {
  const normalized = (platform ?? '').trim().toLowerCase()
  if (normalized === 'windows' || normalized === 'win32') return 'ri-windows-line'
  if (normalized === 'macos' || normalized === 'darwin') return 'ri-macbook-line'
  if (normalized === 'linux') return 'ri-ubuntu-line'
  return 'ri-computer-line'
}

function botDotClass(paused: boolean, state?: OrcaNodeOnlineState): string {
  if (paused) return 'is-paused'
  return state ? `is-${state}` : 'is-online'
}

function activeBotCount(node: OrcaNode): number {
  return node.bots.filter((bot) => !bot.paused).length
}

function measureMenuWidth(triggerEl: HTMLButtonElement | null): string {
  const width = Math.round(triggerEl?.getBoundingClientRect().width ?? 0)
  return `${Math.max(260, width || 480)}px`
}

function optionButtons(listEl: HTMLElement | null): HTMLButtonElement[] {
  return [...(listEl?.querySelectorAll<HTMLButtonElement>('button[role="option"]:not(:disabled)') ?? [])]
}

async function openBotMenu(focusTarget: 'selected' | 'first' | 'last' = 'selected') {
  if (botSelectDisabled.value) return
  nodeMenuOpen.value = false
  botMenuWidth.value = measureMenuWidth(botTriggerRef.value)
  botMenuOpen.value = true
  await nextTick()
  const buttons = optionButtons(botListRef.value)
  if (!buttons.length) return
  const target =
    focusTarget === 'first'
      ? buttons[0]
      : focusTarget === 'last'
        ? buttons[buttons.length - 1]
        : buttons.find((btn) => btn.getAttribute('aria-selected') === 'true') ?? buttons[0]
  target?.scrollIntoView?.({ block: 'nearest' })
  target?.focus({ preventScroll: true })
}

function closeBotMenu(restoreFocus = false) {
  botMenuOpen.value = false
  if (restoreFocus) botTriggerRef.value?.focus({ preventScroll: true })
}

function toggleBotMenu() {
  if (botSelectDisabled.value) return
  if (botMenuOpen.value) closeBotMenu(false)
  else void openBotMenu('selected')
}

function selectBot(nextBotId: string, paused = false) {
  if (paused) return
  selectedBotId.value = nextBotId
  if (isRemoteMode.value) {
    const entry = aggregatedBots.value.find((item) => item.bot.id === nextBotId)
    if (entry) {
      selectedNodeId.value = entry.preferredNode.deviceId
    }
  }
  closeBotMenu(true)
}

async function openNodeMenu(focusTarget: 'selected' | 'first' | 'last' = 'selected') {
  if (sending.value) return
  botMenuOpen.value = false
  nodeMenuWidth.value = measureMenuWidth(nodeTriggerRef.value)
  nodeMenuOpen.value = true
  await nextTick()
  const buttons = optionButtons(nodeListRef.value)
  if (!buttons.length) return
  const target =
    focusTarget === 'first'
      ? buttons[0]
      : focusTarget === 'last'
        ? buttons[buttons.length - 1]
        : buttons.find((btn) => btn.getAttribute('aria-selected') === 'true') ?? buttons[0]
  target?.scrollIntoView?.({ block: 'nearest' })
  target?.focus({ preventScroll: true })
}

function closeNodeMenu(restoreFocus = false) {
  nodeMenuOpen.value = false
  if (restoreFocus) nodeTriggerRef.value?.focus({ preventScroll: true })
}

function toggleNodeMenu() {
  if (sending.value) return
  if (nodeMenuOpen.value) closeNodeMenu(false)
  else void openNodeMenu('selected')
}

function selectNode(nextNodeId: string) {
  selectedNodeId.value = nextNodeId
  if (isRemoteMode.value) {
    const node = nodes.value.find((item) => item.deviceId === nextNodeId)
    if (node) {
      const stillHosted = node.bots.some((item) => item.id === selectedBotId.value && !item.paused)
      if (!stillHosted) {
        const fallback = node.bots.find((item) => !item.paused)
        selectedBotId.value = fallback?.id ?? ''
      }
    }
  }
  closeNodeMenu(true)
}

function onTriggerKeydown(
  event: KeyboardEvent,
  disabled: boolean,
  openFn: (target: 'selected' | 'first' | 'last') => Promise<void>,
) {
  if (disabled) return
  if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    void openFn('selected')
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    void openFn('last')
  }
}

function onMenuKeydown(
  event: KeyboardEvent,
  listEl: HTMLElement | null,
  closeFn: (restoreFocus: boolean) => void,
) {
  const buttons = optionButtons(listEl)
  if (!buttons.length) return
  const currentIndex = buttons.findIndex((btn) => btn === document.activeElement)
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    buttons[(currentIndex + 1 + buttons.length) % buttons.length]?.focus()
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    buttons[(currentIndex - 1 + buttons.length) % buttons.length]?.focus()
  } else if (event.key === 'Home') {
    event.preventDefault()
    buttons[0]?.focus()
  } else if (event.key === 'End') {
    event.preventDefault()
    buttons[buttons.length - 1]?.focus()
  } else if (event.key === 'Tab') {
    closeFn(false)
  }
}

watch(
  [
    selectedNodeId,
    selectedBotId,
    mode,
    instruction,
    includeQuotes,
    selectedAttachmentIds,
  ],
  () => {
    if (isRemoteMode.value) {
      remoteClientRequestId.value = generateOrcaClientRequestId()
    }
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
      loadError.value = formatOrcaDispatchError(
        nodesResult.reason,
        '读取执行节点失败，请重试。',
      )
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
    loadError.value = formatOrcaDispatchError(error, '读取本机 Orca 状态失败，请重试。')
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
    loadError.value = formatOrcaDispatchError(error, '无法打开 Orca，请手动启动后重试。')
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
    const err = error as { status?: number; response?: { status?: number; data?: { message?: string } } }
    const status = err?.status ?? err?.response?.status
    submitError.value =
      status === 409 && !err?.response?.data?.message
        ? '执行节点已开始投递，无法撤回'
        : formatOrcaDispatchError(error, '取消排队失败，请重试。')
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
  if (selectedAtts.length > MAX_ORCA_ATTACHMENTS) {
    submitError.value = `附件数量超限（最多 ${MAX_ORCA_ATTACHMENTS} 个，当前 ${selectedAtts.length} 个），请减少勾选后重试。`
    return
  }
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
    submitError.value = formatOrcaDispatchError(error, '远程派发失败，请重试。')
  } finally {
    sending.value = false
  }
}

async function submit() {
  if (!canSend.value) return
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
    submitError.value = formatOrcaDispatchError(result.error, '发送到 Orca 失败，请重试。')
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
    submitError.value = formatOrcaDispatchError(error, '发送到 Orca 失败，请重试。')
  } finally {
    sending.value = false
  }
}

function handleKeydown(event: KeyboardEvent) {
  if (event.isComposing || botMenuOpen.value || nodeMenuOpen.value) return
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
    event.preventDefault()
    void submit()
  }
}

let warmGeneration: number | undefined
let dialogUnmounted = false

function startAttachmentWarm() {
  const bridge = window.waoOrcaBridge
  if (!bridge?.warmAttachments) return
  const selectedSet = new Set(selectedAttachmentIds.value)
  const paths = visibleAttachments.value
    .filter((att) => att.selectable && selectedSet.has(att.id))
    .map((att) => att.path)
    .slice(0, MAX_ORCA_ATTACHMENTS)
  if (!paths.length) return
  void bridge
    .warmAttachments(paths)
    .then((res) => {
      if (!res?.ok || typeof res.generation !== 'number') return
      if (dialogUnmounted) {
        void bridge.cancelWarmAttachments?.(res.generation).catch(() => {})
        return
      }
      warmGeneration = res.generation
    })
    .catch(() => {})
}

onMounted(() => {
  startAttachmentWarm()
  void fetchBots()
})

onBeforeUnmount(() => {
  dialogUnmounted = true
  if (!sending.value && warmGeneration !== undefined) {
    const gen = warmGeneration
    warmGeneration = undefined
    void window.waoOrcaBridge?.cancelWarmAttachments?.(gen).catch(() => {})
  }
})

watch(
  [loading, () => props.payload.messages.length],
  async () => {
    await nextTick()
    syncPreviewOverflow()
  },
  { immediate: true },
)
</script>

<template>
  <SettingsDialogShell
    title="转到 Orca 去实现"
    description="整理所选聊天上下文并派发至目标 Bot 执行"
    icon="ri-terminal-box-line"
    width="560px"
    height="auto"
    appearance="compact"
    :show-icon="true"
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
        <i class="ri-loader-4-line orca-spin" aria-hidden="true" />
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
          class="orca-route-bar"
          :class="`is-${selectedNode.onlineState}`"
          role="status"
        >
          <div class="orca-route-main">
            <span class="orca-status-dot" :class="`is-${selectedNode.onlineState}`" aria-hidden="true" />
            <span class="orca-route-title">{{ nodeStatusHeadline }}</span>
          </div>
          <span class="orca-route-hint">{{ nodeStatusHint }}</span>
        </div>

        <div class="orca-field">
          <div class="orca-field-head">
            <label for="orca-bot-select">目标 Bot</label>
            <span v-if="isRemoteMode && aggregatedBots.length" class="orca-field-meta">
              {{ aggregatedBots.length }} 个节点 Bot
            </span>
          </div>
          <button
            id="orca-bot-select"
            ref="botTriggerRef"
            type="button"
            class="orca-picker-trigger"
            :class="{ open: botMenuOpen }"
            role="combobox"
            aria-haspopup="listbox"
            aria-label="目标 Bot"
            :aria-expanded="botMenuOpen"
            :aria-controls="botMenuOpen ? botListboxId : undefined"
            :data-value="selectedBotId"
            :disabled="botSelectDisabled"
            @click.stop="toggleBotMenu"
            @keydown="onTriggerKeydown($event, botSelectDisabled, openBotMenu)"
          >
            <span class="orca-picker-value" :class="{ placeholder: !selectedBot }">
              <i
                class="ri-robot-2-line orca-bot-icon"
                :class="{ 'is-paused': selectedBot?.paused }"
                aria-hidden="true"
              />
              <span class="orca-picker-name">{{ selectedBot?.name || '未发现可用 Bot' }}</span>
            </span>
            <span
              v-if="selectedBotTriggerPill"
              class="orca-picker-pill"
              :class="{ 'is-paused': selectedBot?.paused }"
            >
              {{ selectedBotTriggerPill }}
            </span>
            <i class="ri-arrow-down-s-line orca-picker-caret" aria-hidden="true" />
          </button>
          <WaoPopover
            v-if="botMenuOpen && botTriggerRef"
            :anchor="botTriggerRef"
            :width="botMenuWidth"
            :align-start="true"
            class="orca-select-popover"
            @close="closeBotMenu(false)"
          >
            <div
              :id="botListboxId"
              ref="botListRef"
              class="orca-picker-list"
              role="listbox"
              aria-label="目标 Bot"
              @keydown="onMenuKeydown($event, botListRef, closeBotMenu)"
            >
              <template v-if="isRemoteMode">
                <p v-if="!hasRemoteSelectableBots" class="orca-picker-empty">未发现可用 Bot</p>
                <button
                  v-for="entry in aggregatedBots"
                  :key="entry.bot.id"
                  type="button"
                  class="orca-picker-option"
                  role="option"
                  :data-value="entry.bot.id"
                  :aria-selected="entry.bot.id === selectedBotId"
                  :disabled="entry.bot.paused"
                  @click="selectBot(entry.bot.id, entry.bot.paused)"
                >
                  <span
                    class="orca-status-dot"
                    :class="botDotClass(entry.bot.paused, entry.preferredNode.onlineState)"
                    aria-hidden="true"
                  />
                  <span class="orca-option-copy">
                    <span class="orca-option-row">
                      <span class="orca-option-title">{{ entry.bot.name }}</span>
                      <span
                        class="orca-option-badge"
                        :class="entry.bot.paused ? 'is-paused' : `is-${entry.preferredNode.onlineState}`"
                      >
                        {{
                          entry.bot.paused
                            ? `${entry.preferredNode.deviceLabel} · 已暂停`
                            : `${entry.preferredNode.deviceLabel} · ${NODE_STATE_LABELS[entry.preferredNode.onlineState]}`
                        }}
                      </span>
                    </span>
                    <small v-if="entry.bot.specialty" class="orca-option-desc" :title="entry.bot.specialty">{{ entry.bot.specialty }}</small>
                  </span>
                  <i
                    v-if="entry.bot.id === selectedBotId"
                    class="ri-check-line orca-option-check"
                    aria-hidden="true"
                  />
                </button>
              </template>
              <template v-else>
                <p v-if="!bots.length" class="orca-picker-empty">未发现可用 Bot</p>
                <button
                  v-for="bot in bots"
                  :key="bot.id"
                  type="button"
                  class="orca-picker-option"
                  role="option"
                  :data-value="bot.id"
                  :aria-selected="bot.id === selectedBotId"
                  :disabled="bot.paused"
                  @click="selectBot(bot.id, bot.paused)"
                >
                  <span class="orca-status-dot" :class="botDotClass(bot.paused)" aria-hidden="true" />
                  <span class="orca-option-copy">
                    <span class="orca-option-row">
                      <span class="orca-option-title">{{ bot.name }}</span>
                      <span v-if="bot.paused" class="orca-option-badge is-paused">已暂停</span>
                      <span v-else-if="bot.agent" class="orca-option-badge">{{ bot.agent }}</span>
                    </span>
                    <small v-if="bot.specialty" class="orca-option-desc" :title="bot.specialty">{{ bot.specialty }}</small>
                  </span>
                  <i
                    v-if="bot.id === selectedBotId"
                    class="ri-check-line orca-option-check"
                    aria-hidden="true"
                  />
                </button>
              </template>
            </div>
          </WaoPopover>
          <p v-if="selectedBot?.specialty" class="orca-help">{{ selectedBot.specialty }}</p>
        </div>

        <div v-if="isRemoteMode && nodes.length > 0" class="orca-field">
          <div class="orca-field-head">
            <label v-if="nodes.length > 1" for="orca-node-select">执行节点</label>
            <span v-else class="orca-label">执行节点</span>
            <span v-if="nodes.length > 1" class="orca-field-meta">随 Bot 自动联动</span>
          </div>
          <template v-if="nodes.length > 1">
            <button
              id="orca-node-select"
              ref="nodeTriggerRef"
              type="button"
              class="orca-picker-trigger"
              :class="{ open: nodeMenuOpen }"
              role="combobox"
              aria-haspopup="listbox"
              aria-label="执行节点"
              :aria-expanded="nodeMenuOpen"
              :aria-controls="nodeMenuOpen ? nodeListboxId : undefined"
              :data-value="selectedNodeId"
              :disabled="sending"
              @click.stop="toggleNodeMenu"
              @keydown="onTriggerKeydown($event, sending, openNodeMenu)"
            >
              <span v-if="selectedNode" class="orca-picker-value">
                <span class="orca-status-dot" :class="`is-${selectedNode.onlineState}`" aria-hidden="true" />
                <i :class="platformIconClass(selectedNode.platform)" class="orca-platform-icon" aria-hidden="true" />
                <span class="orca-picker-name">{{ selectedNode.deviceLabel }}</span>
              </span>
              <span v-else class="orca-picker-value placeholder">
                <span class="orca-picker-name">请选择执行节点</span>
              </span>
              <span v-if="selectedNode" class="orca-picker-badges">
                <span class="orca-node-badge">{{ formatOrcaPlatformLabel(selectedNode.platform) }}</span>
                <span class="orca-node-badge" :class="`is-${selectedNode.onlineState}`">
                  {{ NODE_STATE_LABELS[selectedNode.onlineState] }}
                </span>
              </span>
              <i class="ri-arrow-down-s-line orca-picker-caret" aria-hidden="true" />
            </button>
            <WaoPopover
              v-if="nodeMenuOpen && nodeTriggerRef"
              :anchor="nodeTriggerRef"
              :width="nodeMenuWidth"
              :align-start="true"
              class="orca-select-popover"
              @close="closeNodeMenu(false)"
            >
              <div
                :id="nodeListboxId"
                ref="nodeListRef"
                class="orca-picker-list"
                role="listbox"
                aria-label="执行节点"
                @keydown="onMenuKeydown($event, nodeListRef, closeNodeMenu)"
              >
                <button
                  v-for="node in nodes"
                  :key="node.deviceId"
                  type="button"
                  class="orca-picker-option"
                  role="option"
                  :data-value="node.deviceId"
                  :aria-selected="node.deviceId === selectedNodeId"
                  @click="selectNode(node.deviceId)"
                >
                  <span class="orca-status-dot" :class="`is-${node.onlineState}`" aria-hidden="true" />
                  <span class="orca-option-copy">
                    <span class="orca-option-row">
                      <i :class="platformIconClass(node.platform)" class="orca-platform-icon" aria-hidden="true" />
                      <span class="orca-option-title">{{ node.deviceLabel }}</span>
                      <span class="orca-node-badge">{{ formatOrcaPlatformLabel(node.platform) }}</span>
                      <span class="orca-node-badge" :class="`is-${node.onlineState}`">
                        {{ NODE_STATE_LABELS[node.onlineState] }}
                      </span>
                    </span>
                    <small class="orca-option-desc">{{ activeBotCount(node) }} 个可用 Bot</small>
                  </span>
                  <i
                    v-if="node.deviceId === selectedNodeId"
                    class="ri-check-line orca-option-check"
                    aria-hidden="true"
                  />
                </button>
              </div>
            </WaoPopover>
          </template>
          <div v-else-if="selectedNode" class="orca-node-readonly" role="group" aria-label="执行节点">
            <span class="orca-status-dot" :class="`is-${selectedNode.onlineState}`" aria-hidden="true" />
            <i :class="platformIconClass(selectedNode.platform)" class="orca-platform-icon" aria-hidden="true" />
            <span class="orca-node-readonly-name">{{ selectedNode.deviceLabel }}</span>
            <span class="orca-node-badge">{{ formatOrcaPlatformLabel(selectedNode.platform) }}</span>
            <span class="orca-node-badge" :class="`is-${selectedNode.onlineState}`">
              {{ NODE_STATE_LABELS[selectedNode.onlineState] }}
            </span>
          </div>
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
              <i class="ri-chat-3-line" aria-hidden="true" />
              <span>主对话</span>
              <span class="orca-mode-tag">推荐</span>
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
              <i class="ri-chat-new-line" aria-hidden="true" />
              <span>新建独立对话</span>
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
          <div class="orca-field-head">
            <label for="orca-instruction">补充指令<span class="orca-optional">（可选）</span></label>
            <span v-if="instructionCount > 0" class="orca-field-meta wao-tabular">
              {{ instructionCount }} / {{ MAX_INSTRUCTION_CHARS }}
            </span>
          </div>
          <textarea
            id="orca-instruction"
            v-model="instruction"
            class="orca-textarea"
            rows="2"
            autofocus
            :maxlength="MAX_INSTRUCTION_CHARS"
            :disabled="sending || Boolean(pendingRetry)"
            placeholder="例如：先排查原因出方案，暂不改代码"
          />
        </div>

        <div class="orca-preview">
          <div class="orca-preview-head">
            <span class="orca-preview-heading">
              <i class="ri-chat-quote-line" aria-hidden="true" />
              <strong>{{ previewHeading }}</strong>
            </span>
            <label v-if="payload.quotes.length" class="orca-quote-toggle">
              <input
                v-model="includeQuotes"
                type="checkbox"
                :disabled="sending || Boolean(pendingRetry)"
              />
              <span>包含引用上下文</span>
            </label>
          </div>
          <div class="orca-preview-body">
            <ul
              v-if="payload.messages.length > 1"
              ref="previewListRef"
              class="orca-preview-list"
              :class="{ 'has-more-below': previewHasMoreBelow }"
              @scroll="syncPreviewOverflow"
            >
              <li v-for="item in payload.messages" :key="item.seq" class="orca-preview-item">
                <div class="orca-preview-meta">
                  <span class="orca-preview-author">[#{{ item.seq }}] {{ item.author }}</span>
                  <time v-if="item.createdAt" class="wao-tabular">{{ formatShortTime(item.createdAt) }}</time>
                </div>
                <p class="orca-preview-item-body">{{ item.textWithMarkers || '（仅附件消息）' }}</p>
              </li>
            </ul>
            <div v-else class="orca-preview-single">
              <div v-if="singleMessage" class="orca-preview-meta">
                <span class="orca-preview-author">{{ singleMessage.author }}</span>
                <time v-if="singleMessage.createdAt" class="wao-tabular">{{ formatShortTime(singleMessage.createdAt) }}</time>
              </div>
              <p class="orca-preview-text">{{ textPreview }}</p>
            </div>

            <div v-if="visibleAttachments.length" class="orca-attachments">
              <div class="orca-att-summary">
                <span
                  class="orca-att-count wao-tabular"
                  :class="{ 'is-warn': isAttachmentNearLimit, 'is-danger': isAttachmentOverLimit }"
                >
                  已勾选 {{ selectedSelectableAttachmentCount }} / {{ MAX_ORCA_ATTACHMENTS }} 个附件
                </span>
              </div>
              <p
                v-if="attachmentLimitNotice"
                class="orca-att-limit-hint"
                :class="{ 'is-danger': isAttachmentOverLimit }"
                :role="isAttachmentOverLimit ? 'alert' : 'status'"
              >
                <i
                  :class="isAttachmentOverLimit ? 'ri-error-warning-line' : 'ri-information-line'"
                  aria-hidden="true"
                />
                <span>{{ attachmentLimitNotice }}</span>
              </p>
              <label
                v-for="att in visibleAttachments"
                :key="att.id"
                class="orca-att-item"
                :class="{ disabled: !att.selectable }"
              >
                <input
                  type="checkbox"
                  class="orca-att-check"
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
                <span v-else class="orca-att-icon-box" aria-hidden="true">
                  <i class="ri-file-text-line" />
                </span>
                <span class="orca-att-meta">
                  <span class="orca-att-title-row">
                    <span class="orca-att-marker">{{ att.marker }}</span>
                    <span class="orca-att-name">{{ att.fileName }}</span>
                  </span>
                  <small v-if="att.disabledReason" class="orca-att-reason">{{
                    att.disabledReason
                  }}</small>
                </span>
              </label>
            </div>
          </div>
        </div>

        <div v-if="isRemoteMode && queuedDispatches.length" class="orca-queue">
          <div class="orca-queue-head">
            <i class="ri-time-line" aria-hidden="true" />
            <strong>本会话排队中（{{ queuedDispatches.length }}）</strong>
          </div>
          <div v-for="job in queuedDispatches" :key="job.id" class="orca-queue-item">
            <span class="orca-queue-meta">
              <span class="orca-queue-bot">{{ job.botName }}</span>
              <span class="orca-queue-sep" aria-hidden="true">·</span>
              <span>{{ job.seqs.length }} 条消息</span>
            </span>
            <WaoButton
              class="orca-queue-cancel"
              :loading="cancellingDispatchId === job.id"
              :disabled="sending"
              @click="cancelQueued(job)"
            >
              取消排队
            </WaoButton>
          </div>
        </div>

        <p
          v-if="sending && !isRemoteMode && !pendingRetry && selectedSelectableAttachmentCount > 0"
          class="orca-sending-hint"
          role="status"
        >
          <i class="ri-loader-4-line orca-spin" aria-hidden="true" />
          <span>正在同步 {{ selectedSelectableAttachmentCount }} 个附件并投递至 Orca…</span>
        </p>

        <p v-if="submitError" class="orca-error" role="alert">{{ submitError }}</p>
      </template>
    </div>

    <template #footer>
      <div class="orca-footer">
        <WaoButton
          v-if="!loading && installed && running"
          variant="ghost"
          class="orca-footer-copy"
          :disabled="sending"
          @click="copyFallbackPrompt"
        >
          <i class="ri-file-copy-line" aria-hidden="true" />
          复制内容
        </WaoButton>
        <div class="orca-footer-actions">
          <WaoButton v-if="!isRemoteMode && pendingRetry" :disabled="sending" @click="discardRetry">
            放弃重试
          </WaoButton>
          <WaoButton :disabled="sending" @click="emit('close')">取消</WaoButton>
          <WaoButton
            v-if="installed && running"
            variant="primary"
            class="orca-submit-btn"
            :disabled="!canSend"
            :loading="sending"
            @click="submit"
          >
            <i
              v-if="!sending"
              :class="isRemoteMode && selectedNode?.onlineState !== 'online' ? 'ri-time-line' : 'ri-send-plane-2-line'"
              aria-hidden="true"
            />
            <span>{{ submitLabel }}</span>
            <kbd v-if="!sending && !pendingRetry" class="orca-kbd" aria-hidden="true">{{ submitShortcutLabel }}</kbd>
          </WaoButton>
        </div>
      </div>
    </template>
  </SettingsDialogShell>
</template>

<style scoped>
.orca-dialog {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: var(--wao-space-2) var(--wao-space-3);
  color: var(--wao-text);
  font-size: var(--wao-font-body);
}

.orca-notice {
  display: flex;
  align-items: flex-start;
  gap: var(--wao-space-1);
  padding: 9px 12px;
  border: 1px solid var(--wao-primary-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-primary-tint);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-help);
  line-height: 1.5;
}

.orca-notice i {
  flex-shrink: 0;
  margin-top: 2px;
  font-size: var(--wao-font-body);
}

.orca-state {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--wao-space-1);
  margin: 0;
  padding: var(--wao-space-4) 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-body);
}

.orca-spin {
  animation: orca-spin 1s linear infinite;
}

@keyframes orca-spin {
  to {
    transform: rotate(360deg);
  }
}

.orca-alert {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px var(--wao-space-2);
  border: 1px solid var(--wao-warning-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
  font-size: var(--wao-font-body);
}

.orca-alert p {
  margin: 0;
  line-height: 1.55;
}

.orca-alert-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--wao-space-1);
}

.orca-route-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 12px;
  padding: 9px 12px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  font-size: var(--wao-font-help);
  line-height: 1.45;
}

.orca-route-bar.is-online {
  border-color: var(--wao-success-line);
  background: var(--wao-success-bg);
  color: var(--wao-success-strong);
}

.orca-route-bar.is-sleeping_or_stale,
.orca-route-bar.is-offline {
  border-color: var(--wao-warning-line);
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
}

.orca-route-main {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.orca-route-title {
  font-weight: var(--wao-weight-heading);
  overflow-wrap: anywhere;
}

.orca-route-hint {
  font-size: var(--wao-font-caption);
  opacity: 0.88;
}

.orca-status-dot {
  width: 8px;
  height: 8px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--wao-text-weak);
}

.orca-status-dot.is-online {
  background: var(--wao-success);
}

.orca-status-dot.is-sleeping_or_stale,
.orca-status-dot.is-offline {
  background: var(--wao-warning);
}

.orca-status-dot.is-paused,
.orca-status-dot.is-muted {
  background: var(--wao-text-faint);
}

.orca-platform-icon {
  flex-shrink: 0;
  font-size: var(--wao-font-body);
  opacity: 0.85;
}

.orca-bot-icon {
  flex-shrink: 0;
  font-size: var(--wao-font-section);
  color: var(--wao-primary-text);
}

.orca-bot-icon.is-paused {
  color: var(--wao-text-weak);
}

.orca-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.orca-field-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--wao-space-1);
}

.orca-field label,
.orca-label {
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text-2);
  line-height: 1.4;
}

.orca-optional {
  font-weight: var(--wao-weight-body);
  color: var(--wao-text-3);
}

.orca-field-meta {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  line-height: 1.4;
}

.orca-picker-trigger {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  width: 100%;
  min-width: 0;
  min-height: var(--wao-control-height);
  padding: 6px 10px 6px 12px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font-family: inherit;
  font-size: var(--wao-font-body);
  line-height: 1.4;
  text-align: left;
  cursor: pointer;
  transition:
    border-color 0.14s ease,
    background-color 0.14s ease,
    box-shadow 0.14s ease;
}

.orca-picker-trigger:hover:not(:disabled) {
  border-color: var(--wao-line-strong);
  background: var(--wao-bg-hover);
}

.orca-picker-trigger.open,
.orca-picker-trigger:focus-visible {
  border-color: var(--wao-primary);
  box-shadow: var(--wao-focus-ring);
  outline: none;
}

.orca-picker-trigger:disabled {
  opacity: 0.58;
  cursor: not-allowed;
}

.orca-picker-value {
  display: inline-flex;
  align-items: center;
  gap: var(--wao-space-1);
  flex: 1;
  min-width: 0;
}

.orca-picker-value.placeholder {
  color: var(--wao-text-3);
}

.orca-picker-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: var(--wao-weight-heading);
}

.orca-picker-value.placeholder .orca-picker-name {
  font-weight: var(--wao-weight-body);
}

.orca-picker-pill {
  flex-shrink: 0;
  max-width: 48%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 2px var(--wao-space-1);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  line-height: 1.4;
}

.orca-picker-pill.is-paused {
  border-color: var(--wao-warning-line);
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
}

.orca-picker-badges {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.orca-picker-caret {
  flex-shrink: 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-section);
  transition: transform 0.16s ease, color 0.14s ease;
}

.orca-picker-trigger.open .orca-picker-caret {
  transform: rotate(180deg);
  color: var(--wao-primary-text);
}

.orca-select-popover {
  z-index: 3200;
}

.orca-picker-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 280px;
  padding: 2px;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.orca-picker-empty {
  margin: 0;
  padding: 12px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
  text-align: center;
}

.orca-picker-option {
  box-sizing: border-box;
  display: flex;
  align-items: flex-start;
  gap: 10px;
  flex: 0 0 auto;
  width: 100%;
  height: auto;
  min-height: 40px;
  padding: 9px 10px;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text);
  font-family: inherit;
  font-size: var(--wao-font-body);
  line-height: 1.4;
  text-align: left;
  white-space: normal;
  cursor: pointer;
  transition:
    background-color 0.12s ease,
    border-color 0.12s ease,
    color 0.12s ease;
}

.orca-picker-option .orca-status-dot {
  margin-top: 6px;
}

.orca-picker-option:hover:not(:disabled),
.orca-picker-option:focus-visible {
  background: var(--wao-bg-hover);
  outline: none;
}

.orca-picker-option:focus-visible {
  border-color: var(--wao-primary-line);
}

.orca-picker-option[aria-selected='true'] {
  border-color: var(--wao-primary-line);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}

.orca-picker-option:disabled {
  opacity: 0.48;
  cursor: not-allowed;
}

.orca-option-copy {
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex: 1 1 auto;
  min-width: 0;
}

.orca-option-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.orca-option-title {
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.orca-picker-option[aria-selected='true'] .orca-option-title {
  color: var(--wao-primary-text);
}

.orca-option-badge {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  max-width: 100%;
  padding: 1px 7px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-body);
  line-height: 1.4;
  white-space: nowrap;
}

.orca-option-badge.is-online {
  border-color: var(--wao-success-line);
  background: var(--wao-success-bg);
  color: var(--wao-success-strong);
}

.orca-option-badge.is-sleeping_or_stale,
.orca-option-badge.is-offline,
.orca-option-badge.is-paused {
  border-color: var(--wao-warning-line);
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
}

.orca-option-desc {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  overflow: hidden;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.orca-option-check {
  flex-shrink: 0;
  margin-top: 2px;
  color: var(--wao-primary-text);
  font-size: var(--wao-font-section);
}

.orca-textarea {
  box-sizing: border-box;
  width: 100%;
  min-height: 68px;
  padding: 9px 12px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font-family: inherit;
  font-size: var(--wao-font-body);
  line-height: 1.6;
  resize: none;
  transition:
    border-color 0.14s ease,
    box-shadow 0.14s ease;
}

.orca-textarea:hover:not(:disabled) {
  border-color: var(--wao-line-strong);
}

.orca-textarea:focus,
.orca-textarea:focus-visible {
  border-color: var(--wao-primary);
  box-shadow: var(--wao-focus-ring);
  outline: none;
}

.orca-textarea:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.orca-mode-group {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px;
  padding: 3px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-segment-track);
}

.orca-mode-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 36px;
  padding: 6px 10px;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-2);
  font-family: inherit;
  font-size: var(--wao-font-help);
  cursor: pointer;
  transition:
    background-color 0.14s ease,
    border-color 0.14s ease,
    color 0.14s ease,
    box-shadow 0.14s ease;
}

.orca-mode-btn i {
  font-size: var(--wao-font-body);
}

.orca-mode-btn:hover:not(:disabled):not(.active) {
  color: var(--wao-text);
  background: var(--wao-bg-hover);
}

.orca-mode-btn.active {
  border-color: var(--wao-primary-line);
  background: var(--wao-segment-active);
  color: var(--wao-primary-text);
  font-weight: var(--wao-weight-heading);
  box-shadow: var(--wao-shadow-card-hover);
}

.orca-mode-btn:focus-visible {
  border-color: var(--wao-primary);
  box-shadow: var(--wao-focus-ring);
  outline: none;
}

.orca-mode-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.orca-mode-tag {
  padding: 1px 6px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-body);
  line-height: 1.35;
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
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-sub);
  overflow: hidden;
}

.orca-preview-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  padding: 9px 12px;
  border-bottom: 1px solid var(--wao-divider);
  font-size: var(--wao-font-help);
  color: var(--wao-text-2);
}

.orca-preview-heading {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.orca-preview-heading i {
  flex-shrink: 0;
  color: var(--wao-primary-text);
  font-size: var(--wao-font-body);
}

.orca-preview-heading strong {
  font-weight: var(--wao-weight-heading);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.orca-quote-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  cursor: pointer;
}

.orca-quote-toggle input {
  accent-color: var(--wao-primary);
}

.orca-preview-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px 12px 12px;
}

.orca-preview-single {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-left: 10px;
  border-left: 3px solid var(--wao-primary-line);
}

.orca-preview-text {
  margin: 0;
  max-height: 112px;
  overflow-y: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: var(--wao-font-help);
  line-height: 1.6;
  color: var(--wao-text);
}

.orca-attachments {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 8px;
  border-top: 1px solid var(--wao-divider);
}

.orca-att-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
}

.orca-att-count {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  line-height: 1.4;
}

.orca-att-count.is-warn {
  color: var(--wao-warning-strong);
  font-weight: var(--wao-weight-heading);
}

.orca-att-count.is-danger {
  color: var(--wao-danger-strong);
  font-weight: var(--wao-weight-heading);
}

.orca-att-limit-hint {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin: 0;
  padding: 7px 10px;
  border: 1px solid var(--wao-warning-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
  font-size: var(--wao-font-caption);
  line-height: 1.45;
}

.orca-att-limit-hint.is-danger {
  border-color: var(--wao-danger-line);
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
}

.orca-att-limit-hint i {
  flex-shrink: 0;
  margin-top: 1px;
  font-size: var(--wao-font-help);
}

.orca-att-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 10px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  cursor: pointer;
  transition: border-color 0.12s ease, background-color 0.12s ease;
}

.orca-att-item:hover:not(.disabled) {
  border-color: var(--wao-line-strong);
  background: var(--wao-bg-hover);
}

.orca-att-item.disabled {
  cursor: not-allowed;
}

.orca-att-item.disabled .orca-att-check,
.orca-att-item.disabled .orca-att-thumb,
.orca-att-item.disabled .orca-att-icon-box,
.orca-att-item.disabled .orca-att-name {
  opacity: 0.55;
}

.orca-att-item.disabled .orca-att-marker {
  border: 1px solid var(--wao-line);
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
}

.orca-att-check {
  flex-shrink: 0;
  accent-color: var(--wao-primary);
}

.orca-att-thumb {
  width: 36px;
  height: 36px;
  flex-shrink: 0;
  object-fit: cover;
  border-radius: var(--wao-radius-checkbox);
  border: 1px solid var(--wao-line);
}

.orca-att-icon-box {
  width: 36px;
  height: 36px;
  flex-shrink: 0;
  display: grid;
  place-items: center;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
  font-size: var(--wao-font-section);
}

.orca-att-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
}

.orca-att-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.orca-att-marker {
  flex-shrink: 0;
  padding: 1px 6px;
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  line-height: 1.4;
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
  opacity: 1;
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
  background: var(--wao-bg-sub);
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
  gap: var(--wao-space-1);
  max-height: 204px;
  margin: 0;
  padding: 0 2px 0 0;
  overflow-y: auto;
  list-style: none;
  scrollbar-width: thin;
  scrollbar-color: var(--wao-line-strong) transparent;
}

.orca-preview-list.has-more-below {
  padding-bottom: 14px;
  -webkit-mask-image: linear-gradient(to bottom, currentColor calc(100% - 22px), transparent);
  mask-image: linear-gradient(to bottom, currentColor calc(100% - 22px), transparent);
}

.orca-preview-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 10px;
  border: 1px solid var(--wao-line);
  border-left: 3px solid var(--wao-primary-line);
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

.orca-preview-author {
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text-2);
}

.orca-preview-item-body {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: var(--wao-font-help);
  line-height: 1.55;
  color: var(--wao-text);
}

.orca-queue {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-1);
  padding: 10px 12px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-sub);
}

.orca-queue-head {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-2);
}

.orca-queue-head i {
  color: var(--wao-warning-strong);
  font-size: var(--wao-font-body);
}

.orca-queue-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  padding: 6px 10px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
}

.orca-queue-meta {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-size: var(--wao-font-help);
  color: var(--wao-text-2);
}

.orca-queue-bot {
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.orca-queue-sep {
  color: var(--wao-text-weak);
}

.orca-queue-cancel {
  min-height: 30px;
  padding: 4px 10px;
  font-size: var(--wao-font-caption);
}

.orca-error {
  margin: 0;
  padding: 9px 12px;
  border: 1px solid var(--wao-danger-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-help);
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.orca-sending-hint {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  line-height: 1.45;
}

.orca-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  flex-wrap: wrap;
}

.orca-footer-copy {
  margin-left: -10px;
  padding-left: 10px;
  padding-right: 10px;
  color: var(--wao-text-2);
}

.orca-footer-copy:hover:not(:disabled) {
  color: var(--wao-primary-text);
  background: var(--wao-bg-hover);
}

.orca-footer-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--wao-space-1);
  margin-left: auto;
  flex-wrap: wrap;
}

.orca-submit-btn {
  padding-inline: 14px 12px;
}

.orca-kbd {
  margin-inline-start: 4px;
  padding: 1px 5px;
  border-radius: var(--wao-radius-checkbox);
  border: 1px solid var(--wao-kbd-border);
  background: var(--wao-kbd-bg);
  color: currentColor;
  font-family: var(--wao-font-mono);
  font-size: var(--wao-font-caption);
  line-height: 1.3;
}

@media (max-width: 650px) {
  .orca-dialog {
    padding: var(--wao-space-2);
  }
  .orca-picker-pill {
    max-width: 42%;
  }
}

@media (pointer: coarse) {
  .orca-picker-trigger,
  .orca-picker-option,
  .orca-mode-btn {
    min-height: 44px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .orca-spin {
    animation: none;
  }
}
</style>
