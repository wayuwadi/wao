<script setup lang="ts">
import { computed, ref } from 'vue'
import { submitConversionReceipt, type MessageConversion } from '@/api/conversations'
import {
  cancelOrcaDispatch,
  fetchOrcaNodes,
  listOrcaDispatches,
  type OrcaDispatch,
} from '@/api/orcaRelay'
import {
  formatOrcaBatchRange,
  ORCA_RECEIPT_LABELS,
  parseOrcaBatchMeta,
  pickPrimaryOrcaConversion,
  resolveOrcaReceiptState,
  type OrcaReceiptState,
} from '@/utils/chatOrcaHandoff'
import WaoPopover from '@/components/ui/WaoPopover.vue'
import WaoButton from '@/components/ui/WaoButton.vue'

type SupportedKind = 'todo' | 'task' | 'note' | 'orca'
const ORDER: SupportedKind[] = ['todo', 'task', 'note', 'orca']

const META: Record<SupportedKind, { short: string; full: string; icon: string }> = {
  todo: { short: '待办', full: '个人待办', icon: 'ri-checkbox-circle-line' },
  task: { short: '任务', full: '项目任务', icon: 'ri-task-line' },
  note: { short: '小记', full: '小记', icon: 'ri-sticky-note-line' },
  orca: { short: 'Orca', full: 'Orca 执行', icon: 'ri-flashlight-line' },
}

const ORCA_STATE_ICONS: Record<OrcaReceiptState, string> = {
  queued: 'ri-time-line',
  delivered: 'ri-flashlight-line',
  running: 'ri-flashlight-line',
  needs_you: '',
  done: 'ri-check-line',
  failed: 'ri-error-warning-line',
}

const props = defineProps<{
  items: MessageConversion[]
  roomId?: string
}>()

const emit = defineEmits<{
  open: [item: MessageConversion]
  cancelled: [seqs: number[]]
  receipt: [item: MessageConversion]
}>()

interface BadgeGroup {
  kind: SupportedKind
  items: MessageConversion[]
  orcaState: OrcaReceiptState | null
  orcaBatchCount: number
  failed: boolean
  icon: string
  shortLabel: string
  title: string
}

function orcaStateLabel(status?: string | null): string {
  return ORCA_RECEIPT_LABELS[resolveOrcaReceiptState(status)]
}

function orcaStateHasDot(state: OrcaReceiptState | null): boolean {
  return state === 'needs_you'
}

function orcaStateClass(state: OrcaReceiptState): string {
  return state === 'needs_you' ? 'is-needs-you' : `is-${state}`
}

const filtered = computed(() =>
  props.items.filter(
    (item): item is MessageConversion & { kind: SupportedKind } =>
      ORDER.includes(item.kind as SupportedKind) && item.status !== 'revoked',
  ),
)

const groups = computed<BadgeGroup[]>(() => {
  const buckets = new Map<SupportedKind, MessageConversion[]>()
  for (const item of filtered.value) {
    const kind = item.kind
    const list = buckets.get(kind) ?? []
    list.push(item)
    buckets.set(kind, list)
  }
  const out: BadgeGroup[] = []
  for (const kind of ORDER) {
    const list = buckets.get(kind)
    if (!list?.length) continue
    const base = META[kind]
    if (kind === 'orca') {
      const primary = pickPrimaryOrcaConversion(list) ?? list[list.length - 1]!
      const orcaState = resolveOrcaReceiptState(primary.status)
      const orcaBatchCount = parseOrcaBatchMeta(primary.meta).batchCount
      const failed = list.some((item) => resolveOrcaReceiptState(item.status) === 'failed')
      out.push({
        kind,
        items: list,
        orcaState,
        orcaBatchCount,
        failed,
        icon: ORCA_STATE_ICONS[orcaState],
        shortLabel: ORCA_RECEIPT_LABELS[orcaState],
        title: buildGroupTitle(kind, list, failed),
      })
      continue
    }
    out.push({
      kind,
      items: list,
      orcaState: null,
      orcaBatchCount: 1,
      failed: false,
      icon: base.icon,
      shortLabel: base.short,
      title: buildGroupTitle(kind, list, false),
    })
  }
  return out
})

const openKind = ref<SupportedKind | null>(null)
const anchorMap = new Map<SupportedKind, HTMLElement>()
const activeAnchor = computed(() => (openKind.value ? anchorMap.get(openKind.value) ?? null : null))
const activeGroup = computed(() =>
  openKind.value ? groups.value.find((group) => group.kind === openKind.value) ?? null : null,
)
const remoteDispatches = ref<OrcaDispatch[]>([])
const nodeLabels = ref<Record<string, string>>({})
const cancelBusyId = ref('')
const receiptBusyId = ref('')
const openFallbackId = ref('')
const actionError = ref('')

function closePopover() {
  openKind.value = null
  openFallbackId.value = ''
}

function toggleFallbackMenu(entryId: string) {
  openFallbackId.value = openFallbackId.value === entryId ? '' : entryId
}

function setAnchor(kind: SupportedKind, el: unknown) {
  if (el instanceof HTMLElement) anchorMap.set(kind, el)
  else anchorMap.delete(kind)
}

function formatTime(value?: string | null) {
  if (!value) return ''
  if (/(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) {
    const dt = new Date(value)
    if (!Number.isNaN(dt.getTime())) {
      const pad = (n: number) => String(n).padStart(2, '0')
      return `${pad(dt.getMonth() + 1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}`
    }
  }
  return value.replace('T', ' ').slice(5, 16)
}

function entryDisplayTime(entry: MessageConversion): string {
  if (entry.kind === 'orca') {
    if (entry.status === 'done' && entry.meta?.doneAt) {
      return `${formatTime(entry.meta.doneAt)} 完成`
    }
    return formatTime(entry.updatedAt || entry.createdAt)
  }
  return formatTime(entry.createdAt)
}

function matchingDispatch(entry: MessageConversion): OrcaDispatch | undefined {
  if (!props.roomId || entry.kind !== 'orca' || !entry.mine) return undefined
  const label = entry.meta?.label || ''
  return remoteDispatches.value.find(
    (d) =>
      d.seqs.includes(entry.seq) &&
      (entry.status === 'queued'
        ? d.status === 'queued'
        : entry.status === 'failed'
          ? d.status === 'failed' || d.status === 'expired'
          : d.status === entry.status ||
            (resolveOrcaReceiptState(entry.status) === 'delivered' &&
              (d.status === 'delivered' || d.status === 'succeeded'))) &&
      (!label || d.botName.includes(label) || label.includes(d.botName.slice(0, 8))),
  )
}

function entryHostLabel(entry: MessageConversion): string {
  const metaEnv = (entry.meta?.environment ?? '').trim()
  if (metaEnv) return metaEnv
  const dispatch = matchingDispatch(entry)
  const nodeId = (dispatch?.claimedNodeId || dispatch?.targetNodeId || '').trim()
  if (!nodeId) return ''
  return nodeLabels.value[nodeId] || nodeId
}

function entryBatchText(entry: MessageConversion): string {
  return formatOrcaBatchRange(entry.meta)
}

async function loadRoomDispatchesIfNeeded(group: BadgeGroup) {
  if (!props.roomId || group.kind !== 'orca') return
  const needsDetail = group.items.some(
    (item) => item.mine && (item.status === 'queued' || item.status === 'failed'),
  )
  if (!needsDetail) return
  actionError.value = ''
  try {
    remoteDispatches.value = await listOrcaDispatches(props.roomId, 20)
    const missingNodeIds = remoteDispatches.value
      .map((d) => (d.claimedNodeId || d.targetNodeId || '').trim())
      .filter((id) => Boolean(id) && !nodeLabels.value[id])
    if (missingNodeIds.length) {
      try {
        const res = await fetchOrcaNodes()
        if (Array.isArray(res?.nodes)) {
          const next = { ...nodeLabels.value }
          for (const node of res.nodes) {
            if (node?.deviceId && node?.deviceLabel) {
              next[node.deviceId] = node.deviceLabel
            }
          }
          nodeLabels.value = next
        }
      } catch {
        /* friendly host label lookup is best-effort */
      }
    }
  } catch {
    remoteDispatches.value = []
  }
}

async function handleCancelDispatch(dispatch: OrcaDispatch) {
  if (cancelBusyId.value || receiptBusyId.value) return
  cancelBusyId.value = dispatch.id
  actionError.value = ''
  try {
    await cancelOrcaDispatch(dispatch.id)
    remoteDispatches.value = remoteDispatches.value.map((d) =>
      d.id === dispatch.id ? { ...d, status: 'cancelled' } : d,
    )
    openKind.value = null
    emit('cancelled', dispatch.seqs)
  } catch (error) {
    const failure = error as { response?: { status?: number; data?: { message?: string } }; message?: string }
    actionError.value =
      failure?.response?.data?.message ||
      (failure?.response?.status === 409 ? '执行节点已开始投递，无法撤回' : failure?.message || '取消排队失败，请重试')
  } finally {
    cancelBusyId.value = ''
  }
}

function canMarkDone(entry: MessageConversion): boolean {
  return entry.kind === 'orca' && entry.mine && entry.status !== 'done' && Boolean(props.roomId)
}

async function handleMarkDone(entry: MessageConversion) {
  if (receiptBusyId.value || cancelBusyId.value || !canMarkDone(entry) || !props.roomId) return
  receiptBusyId.value = entry.id
  openFallbackId.value = ''
  actionError.value = ''
  try {
    const updated = await submitConversionReceipt(props.roomId, entry.seq, entry.id, {
      status: 'done',
      autoNotify: false,
      source: 'manual',
    })
    emit('receipt', updated)
  } catch (error) {
    const failure = error as { response?: { status?: number; data?: { message?: string } }; message?: string }
    actionError.value =
      failure?.response?.data?.message ||
      (failure?.response?.status === 409 ? '该派发已取消，无法标记已完成' : failure?.message || '标记已完成失败，请重试')
  } finally {
    receiptBusyId.value = ''
  }
}

function itemSummary(item: MessageConversion): string {
  const kind = item.kind as SupportedKind
  if (kind === 'orca') {
    const stateText = orcaStateLabel(item.status)
    const label = item.meta?.label ? ` · ${item.meta.label}` : ''
    const { batchCount } = parseOrcaBatchMeta(item.meta)
    const batch = batchCount > 1 ? ` · ${batchCount}条合并` : ''
    const code = item.status === 'failed' && item.meta?.errorCode ? `（${item.meta.errorCode}）` : ''
    return `${item.creatorName} 已转给 Orca：${stateText}${label}${batch}${code}`
  }
  if (!item.accessible) {
    const kindLabel = kind === 'note' ? '私密小记' : kind === 'todo' ? '个人待办' : '项目任务'
    return `由 ${item.creatorName} 转为${kindLabel} · 仅本人可见`
  }
  const kindLabel = META[kind].full
  const title = item.targetTitle ? `「${item.targetTitle}」` : ''
  const state = item.targetStatus ? ` · ${item.targetStatus}` : ''
  return `${item.creatorName} 已转为${kindLabel}${title}${state}`
}

function hasOrcaBridge(): boolean {
  return typeof window !== 'undefined' && typeof window.waoOrcaBridge?.openBot === 'function'
}

function canJumpOrca(item: MessageConversion): boolean {
  return item.kind === 'orca' && item.mine && hasOrcaBridge()
}

function buildGroupTitle(kind: SupportedKind, list: MessageConversion[], failed: boolean): string {
  if (list.length === 1) {
    const one = list[0]!
    if (kind === 'orca') {
      return `${itemSummary(one)}（点击查看回执）`
    }
    const hint = one.accessible && one.targetRoute ? '（点击查看）' : ''
    return itemSummary(one) + hint
  }
  const suffix = failed ? '（含失败记录）' : ''
  return `${META[kind].full} · ${list.length} 条${suffix}（点击查看明细）`
}

function handleClick(group: BadgeGroup) {
  if (group.items.length === 1) {
    const only = group.items[0]!
    if (only.kind !== 'orca' && only.accessible && only.targetRoute) {
      closePopover()
      emit('open', only)
      return
    }
  }
  const next = openKind.value === group.kind ? null : group.kind
  openKind.value = next
  openFallbackId.value = ''
  actionError.value = ''
  if (next) void loadRoomDispatchesIfNeeded(group)
}

function openFromPopover(item: MessageConversion) {
  if (item.kind === 'orca') {
    if (!canJumpOrca(item)) return
    closePopover()
    emit('open', item)
    return
  }
  if (!item.accessible || !item.targetRoute) return
  closePopover()
  emit('open', item)
}
</script>

<template>
  <div
    v-if="groups.length"
    class="im-conv-rail"
    role="group"
    aria-label="消息转存标识"
  >
      <button
        v-for="group in groups"
        :key="group.kind"
        :ref="(el) => setAnchor(group.kind, el)"
        type="button"
        class="im-conv-chip"
        :class="[
          `is-${group.kind}`,
          group.orcaState ? orcaStateClass(group.orcaState) : '',
        ]"
        :title="group.title"
        :aria-label="group.title"
        :aria-expanded="openKind === group.kind"
        @click.stop="handleClick(group)"
      >
        <span v-if="orcaStateHasDot(group.orcaState)" class="im-conv-dot" aria-hidden="true" />
        <i v-if="group.icon" :class="group.icon" aria-hidden="true" />
        <span class="im-conv-label">{{ group.shortLabel }}</span>
        <span v-if="group.kind === 'orca' && group.orcaBatchCount > 1" class="im-conv-batch">
          ·{{ group.orcaBatchCount }}条
        </span>
        <span v-if="group.items.length > 1" class="im-conv-count">×{{ group.items.length }}</span>
      </button>

    <WaoPopover
      v-if="activeGroup && activeAnchor"
      :anchor="activeAnchor"
      width="min(316px, calc(100vw - 24px))"
      align-start
      class="im-conv-popover"
      :aria-label="META[activeGroup.kind].full + '转存记录'"
      @close="closePopover"
    >
      <div class="im-conv-pop-head">
        <strong>{{ META[activeGroup.kind].full }}</strong>
        <span class="im-conv-pop-total">{{ activeGroup.items.length }} 条</span>
      </div>
      <div class="im-conv-pop-list">
        <template v-for="entry in activeGroup.items" :key="entry.id">
          <button
            v-if="entry.kind !== 'orca' && entry.accessible && entry.targetRoute"
            type="button"
            class="im-conv-pop-item is-link"
            @click="openFromPopover(entry)"
          >
            <span class="im-conv-pop-main">{{ itemSummary(entry) }}</span>
            <span class="im-conv-pop-meta">
              <time v-if="entryDisplayTime(entry)">{{ entryDisplayTime(entry) }}</time>
              <span class="im-conv-pop-action">查看</span>
            </span>
          </button>
          <div v-else-if="entry.kind === 'orca'" class="im-conv-pop-item is-orca-entry">
            <div class="im-conv-pop-orca-head">
              <span
                class="im-conv-pop-status"
                :class="orcaStateClass(resolveOrcaReceiptState(entry.status))"
              >
                <span
                  v-if="orcaStateHasDot(resolveOrcaReceiptState(entry.status))"
                  class="im-conv-dot"
                  aria-hidden="true"
                />
                <i
                  v-if="ORCA_STATE_ICONS[resolveOrcaReceiptState(entry.status)]"
                  :class="ORCA_STATE_ICONS[resolveOrcaReceiptState(entry.status)]"
                  aria-hidden="true"
                />
                {{ orcaStateLabel(entry.status) }}
              </span>
              <span v-if="entry.meta?.label" class="im-conv-pop-bot">{{ entry.meta.label }}</span>
            </div>
            <p v-if="!entry.mine && entry.creatorName" class="im-conv-pop-detail">
              由 {{ entry.creatorName }} 转交
            </p>
            <p v-if="entryHostLabel(entry)" class="im-conv-pop-detail">
              目标主机：{{ entryHostLabel(entry) }}
            </p>
            <p v-if="entryBatchText(entry)" class="im-conv-pop-detail">
              {{ entryBatchText(entry) }}
            </p>
            <p v-if="entry.status === 'failed' && entry.meta?.errorCode" class="im-conv-pop-detail">
              错误码：{{ entry.meta.errorCode }}
            </p>
            <p v-if="entry.mine && entry.meta?.summary" class="im-conv-pop-summary">
              {{ entry.meta.summary }}
            </p>
            <p
              v-if="
                (matchingDispatch(entry)?.status === 'failed' ||
                  matchingDispatch(entry)?.status === 'expired') &&
                matchingDispatch(entry)?.errorMessage
              "
              class="im-conv-pop-error"
            >
              {{ matchingDispatch(entry)?.errorMessage }}
            </p>
            <p
              v-if="entry.mine && !hasOrcaBridge()"
              class="im-conv-pop-hint"
            >
              请在 Mac 客户端点击直达 Orca
            </p>
            <div class="im-conv-pop-meta">
              <time v-if="entryDisplayTime(entry)">
                {{ entryDisplayTime(entry) }}
              </time>
              <div
                v-if="canJumpOrca(entry) || canMarkDone(entry) || matchingDispatch(entry)?.status === 'queued'"
                class="im-conv-pop-actions"
              >
                <WaoButton
                  v-if="canJumpOrca(entry)"
                  size="small"
                  variant="primary"
                  @click.stop="openFromPopover(entry)"
                >
                  打开 Orca ↗
                </WaoButton>
                <WaoButton
                  v-if="matchingDispatch(entry)?.status === 'queued'"
                  size="small"
                  :loading="cancelBusyId === matchingDispatch(entry)?.id"
                  :disabled="Boolean(receiptBusyId || cancelBusyId)"
                  @click.stop="handleCancelDispatch(matchingDispatch(entry)!)"
                >
                  取消排队
                </WaoButton>
                <button
                  v-if="canMarkDone(entry)"
                  type="button"
                  class="im-conv-more-btn"
                  title="更多操作"
                  aria-label="更多操作"
                  :aria-expanded="openFallbackId === entry.id"
                  :disabled="Boolean(receiptBusyId || cancelBusyId)"
                  @click.stop="toggleFallbackMenu(entry.id)"
                >
                  ⋯
                </button>
              </div>
            </div>
            <div
              v-if="canMarkDone(entry) && openFallbackId === entry.id"
              class="im-conv-fallback-menu"
              role="menu"
            >
              <button
                type="button"
                class="im-conv-fallback-item"
                role="menuitem"
                :disabled="Boolean(receiptBusyId || cancelBusyId)"
                @click.stop="handleMarkDone(entry)"
              >
                {{ receiptBusyId === entry.id ? '标记中…' : '手动标记已完成' }}
              </button>
            </div>
          </div>
          <div v-else class="im-conv-pop-item">
            <span class="im-conv-pop-main">{{ itemSummary(entry) }}</span>
            <div class="im-conv-pop-meta">
              <time v-if="entryDisplayTime(entry)">
                {{ entryDisplayTime(entry) }}
              </time>
            </div>
          </div>
        </template>
        <p v-if="actionError" class="im-conv-pop-error" role="alert">{{ actionError }}</p>
      </div>
    </WaoPopover>
  </div>
</template>

<style scoped>
.im-conv-rail {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
}
.im-conv-rail > button.im-conv-chip[type='button'] {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-height: 24px;
  padding: 2px 8px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-card);
  color: var(--wao-text-3);
  font-family: inherit;
  font-size: var(--wao-font-caption);
  font-weight: 500;
  line-height: 1.3;
  white-space: nowrap;
  cursor: pointer;
  transition: border-color 0.18s ease, background-color 0.18s ease, color 0.18s ease;
}
.im-conv-rail > button.im-conv-chip[type='button'].is-todo {
  color: var(--wao-success-strong);
  background: var(--wao-success-bg);
  border-color: var(--wao-success-line);
}
.im-conv-rail > button.im-conv-chip[type='button'].is-todo:hover {
  color: var(--wao-success-strong);
  border-color: var(--wao-success);
}
.im-conv-rail > button.im-conv-chip[type='button'].is-task {
  color: var(--wao-primary-text);
  background: var(--wao-primary-soft);
  border-color: color-mix(in srgb, var(--wao-primary) 42%, var(--wao-primary-line));
}
.im-conv-rail > button.im-conv-chip[type='button'].is-task:hover {
  color: var(--wao-primary-text);
  border-color: var(--wao-primary);
}
.im-conv-rail > button.im-conv-chip[type='button'].is-note {
  color: var(--wao-warning-strong);
  background: var(--wao-warning-bg);
  border-color: var(--wao-warning-line);
}
.im-conv-rail > button.im-conv-chip[type='button'].is-note:hover {
  color: var(--wao-warning-strong);
  border-color: var(--wao-warning);
}
.im-conv-rail > button.im-conv-chip[type='button'].is-orca {
  color: var(--wao-conv-orca-fg);
  background: var(--wao-conv-orca-bg);
  border-color: var(--wao-conv-orca-line);
}
.im-conv-rail > button.im-conv-chip[type='button'].is-orca:hover {
  color: var(--wao-conv-orca-fg);
  border-color: var(--wao-conv-orca-fg);
}
.im-conv-rail > button.im-conv-chip[type='button'].is-orca.is-queued {
  color: var(--wao-text-2);
  background: var(--wao-bg-sub);
  border-color: var(--wao-line);
}
.im-conv-rail > button.im-conv-chip[type='button'].is-orca.is-queued:hover {
  color: var(--wao-text);
  border-color: var(--wao-text-3);
}
.im-conv-rail > button.im-conv-chip[type='button'].is-orca.is-delivered {
  color: var(--wao-conv-orca-fg);
  background: var(--wao-conv-orca-bg);
  border-color: var(--wao-conv-orca-line);
}
.im-conv-rail > button.im-conv-chip[type='button'].is-orca.is-delivered:hover {
  color: var(--wao-conv-orca-fg);
  border-color: var(--wao-conv-orca-fg);
}
.im-conv-rail > button.im-conv-chip[type='button'].is-orca.is-running {
  color: var(--wao-primary-text);
  background: var(--wao-primary-soft);
  border-color: var(--wao-primary-line);
}
.im-conv-rail > button.im-conv-chip[type='button'].is-orca.is-running:hover {
  color: var(--wao-primary-text);
  border-color: var(--wao-primary);
}
.im-conv-rail > button.im-conv-chip[type='button'].is-orca.is-needs-you {
  color: var(--wao-conv-orca-needs-fg);
  background: var(--wao-conv-orca-needs-bg);
  border-color: var(--wao-conv-orca-needs-line);
  font-weight: 600;
}
.im-conv-rail > button.im-conv-chip[type='button'].is-orca.is-needs-you:hover {
  color: var(--wao-conv-orca-needs-fg);
  border-color: var(--wao-conv-orca-needs-fg);
}
.im-conv-rail > button.im-conv-chip[type='button'].is-orca.is-done {
  color: var(--wao-conv-orca-done-fg);
  background: var(--wao-conv-orca-done-bg);
  border-color: var(--wao-conv-orca-done-line);
  font-weight: 600;
}
.im-conv-rail > button.im-conv-chip[type='button'].is-orca.is-done:hover {
  color: var(--wao-conv-orca-done-fg);
  border-color: var(--wao-conv-orca-done-fg);
}
.im-conv-rail > button.im-conv-chip[type='button'].is-orca.is-failed {
  color: var(--wao-danger-strong);
  background: var(--wao-danger-bg);
  border-color: var(--wao-danger-line);
}
.im-conv-rail > button.im-conv-chip[type='button'].is-orca.is-failed:hover {
  color: var(--wao-danger-strong);
  border-color: var(--wao-danger);
}
.im-conv-rail > button.im-conv-chip[type='button']:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
}
.im-conv-dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
  flex-shrink: 0;
}
.im-conv-batch {
  opacity: 0.82;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}
.im-conv-count {
  font-variant-numeric: tabular-nums;
}
.im-conv-pop-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-inline: var(--wao-space-1);
  padding-block-end: var(--wao-space-1);
  border-bottom: 1px solid var(--wao-line);
  font-size: var(--wao-font-help);
  color: var(--wao-text);
}
.im-conv-pop-total {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.im-conv-pop-list {
  display: grid;
  gap: var(--wao-radius-checkbox);
  padding-top: var(--wao-space-1);
}
.im-conv-pop-item {
  display: grid;
  gap: 6px;
  width: 100%;
  padding: var(--wao-space-1);
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
  line-height: 1.5;
  text-align: start;
}
.im-conv-pop-item.is-link {
  cursor: pointer;
}
.im-conv-pop-item.is-link:hover,
.im-conv-pop-item.is-link:focus-visible {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.im-conv-pop-orca-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.im-conv-pop-status {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 7px;
  border: 1px solid var(--wao-conv-orca-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-conv-orca-bg);
  color: var(--wao-conv-orca-fg);
  font-size: var(--wao-font-caption);
  font-weight: 600;
  line-height: 1.4;
}
.im-conv-pop-status.is-queued {
  color: var(--wao-text-2);
  background: var(--wao-bg-sub);
  border-color: var(--wao-line);
}
.im-conv-pop-status.is-delivered {
  color: var(--wao-conv-orca-fg);
  background: var(--wao-conv-orca-bg);
  border-color: var(--wao-conv-orca-line);
}
.im-conv-pop-status.is-running {
  color: var(--wao-primary-text);
  background: var(--wao-primary-soft);
  border-color: var(--wao-primary-line);
}
.im-conv-pop-status.is-needs-you {
  color: var(--wao-conv-orca-needs-fg);
  background: var(--wao-conv-orca-needs-bg);
  border-color: var(--wao-conv-orca-needs-line);
}
.im-conv-pop-status.is-done {
  color: var(--wao-conv-orca-done-fg);
  background: var(--wao-conv-orca-done-bg);
  border-color: var(--wao-conv-orca-done-line);
}
.im-conv-pop-status.is-failed {
  color: var(--wao-danger-strong);
  background: var(--wao-danger-bg);
  border-color: var(--wao-danger-line);
}
.im-conv-pop-bot {
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  font-weight: 600;
  overflow-wrap: anywhere;
}
.im-conv-pop-detail {
  margin: 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  line-height: 1.4;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.im-conv-pop-summary {
  margin: 0;
  padding: 6px 8px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text);
  font-size: var(--wao-font-caption);
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.im-conv-pop-main {
  overflow-wrap: anywhere;
}
.im-conv-pop-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.im-conv-pop-action {
  color: var(--wao-primary-text);
  font-weight: 600;
}
.im-conv-pop-error {
  margin: 0;
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-caption);
  overflow-wrap: anywhere;
}
.im-conv-pop-hint {
  margin: 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.im-conv-pop-actions {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  flex-shrink: 0;
  gap: var(--wao-space-1);
}
.im-conv-more-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 26px;
  height: 26px;
  padding: 0 6px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-family: inherit;
  font-size: var(--wao-font-help);
  line-height: 1;
  cursor: pointer;
}
.im-conv-more-btn:hover:not(:disabled),
.im-conv-more-btn:focus-visible {
  background: var(--wao-bg-hover);
  border-color: var(--wao-line-strong, var(--wao-line));
  color: var(--wao-text);
}
.im-conv-more-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.im-conv-fallback-menu {
  display: flex;
  justify-content: flex-end;
  padding-top: 6px;
  border-top: 1px dashed var(--wao-line);
}
.im-conv-fallback-item {
  display: inline-flex;
  align-items: center;
  padding: 4px 10px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font-family: inherit;
  font-size: var(--wao-font-caption);
  line-height: 1.4;
  white-space: nowrap;
  cursor: pointer;
}
.im-conv-fallback-item:hover:not(:disabled),
.im-conv-fallback-item:focus-visible {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
</style>
