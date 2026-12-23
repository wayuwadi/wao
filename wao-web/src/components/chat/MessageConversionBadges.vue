<script setup lang="ts">
import { computed, ref } from 'vue'
import type { MessageConversion } from '@/api/conversations'
import { cancelOrcaDispatch, listOrcaDispatches, type OrcaDispatch } from '@/api/orcaRelay'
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

const ORCA_STATUS_LABELS: Record<string, string> = {
  queued: '已排队',
  running: '执行中',
  succeeded: '已完成',
  failed: '执行失败',
}

const props = defineProps<{
  items: MessageConversion[]
  roomId?: string
}>()

const emit = defineEmits<{
  open: [item: MessageConversion]
  cancelled: [seqs: number[]]
}>()

interface BadgeGroup {
  kind: SupportedKind
  items: MessageConversion[]
  failed: boolean
  icon: string
  shortLabel: string
  title: string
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
    const latest = list[list.length - 1]!
    const failed = kind === 'orca' && latest.status === 'failed'
    const base = META[kind]
    const shortLabel = failed ? '失败' : base.short
    out.push({
      kind,
      items: list,
      failed,
      icon: failed ? 'ri-error-warning-line' : base.icon,
      shortLabel,
      title: buildGroupTitle(kind, list, failed),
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
const cancelBusyId = ref('')
const cancelError = ref('')

function setAnchor(kind: SupportedKind, el: unknown) {
  if (el instanceof HTMLElement) anchorMap.set(kind, el)
  else anchorMap.delete(kind)
}

function formatTime(value?: string | null) {
  if (!value) return ''
  return value.replace('T', ' ').slice(5, 16)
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
          : d.status === entry.status) &&
      (!label || d.botName.includes(label) || label.includes(d.botName.slice(0, 8))),
  )
}

async function loadRoomDispatchesIfNeeded(group: BadgeGroup) {
  if (!props.roomId || group.kind !== 'orca') return
  const needsDetail = group.items.some(
    (item) => item.mine && (item.status === 'queued' || item.status === 'failed'),
  )
  if (!needsDetail) return
  cancelError.value = ''
  try {
    remoteDispatches.value = await listOrcaDispatches(props.roomId, 20)
  } catch {
    remoteDispatches.value = []
  }
}

async function handleCancelDispatch(dispatch: OrcaDispatch) {
  if (cancelBusyId.value) return
  cancelBusyId.value = dispatch.id
  cancelError.value = ''
  try {
    await cancelOrcaDispatch(dispatch.id)
    remoteDispatches.value = remoteDispatches.value.map((d) =>
      d.id === dispatch.id ? { ...d, status: 'cancelled' } : d,
    )
    openKind.value = null
    emit('cancelled', dispatch.seqs)
  } catch (error) {
    const failure = error as { response?: { status?: number; data?: { message?: string } }; message?: string }
    cancelError.value =
      failure?.response?.data?.message ||
      (failure?.response?.status === 409 ? '执行节点已开始投递，无法撤回' : failure?.message || '取消排队失败，请重试')
  } finally {
    cancelBusyId.value = ''
  }
}

function itemSummary(item: MessageConversion): string {
  const kind = item.kind as SupportedKind
  if (kind === 'orca') {
    const stateText = ORCA_STATUS_LABELS[item.status] || item.status
    const label = item.meta?.label ? ` · ${item.meta.label}` : ''
    const code = item.status === 'failed' && item.meta?.errorCode ? `（${item.meta.errorCode}）` : ''
    return `${item.creatorName} 已转给 Orca：${stateText}${label}${code}`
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

function canDirectJumpOrca(item: MessageConversion): boolean {
  return canJumpOrca(item) && item.status !== 'queued' && item.status !== 'failed'
}

function buildGroupTitle(kind: SupportedKind, list: MessageConversion[], failed: boolean): string {
  if (list.length === 1) {
    const one = list[0]!
    if (kind === 'orca') {
      const hint = canDirectJumpOrca(one)
        ? '（点击打开 Orca）'
        : one.mine && !hasOrcaBridge()
          ? '（请在 Mac 客户端点击直达 Orca）'
          : ''
      return itemSummary(one) + hint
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
      openKind.value = null
      emit('open', only)
      return
    }
    if (canDirectJumpOrca(only)) {
      openKind.value = null
      emit('open', only)
      return
    }
  }
  const next = openKind.value === group.kind ? null : group.kind
  openKind.value = next
  if (next) void loadRoomDispatchesIfNeeded(group)
}

function openFromPopover(item: MessageConversion) {
  if (item.kind === 'orca') {
    if (!canJumpOrca(item)) return
    openKind.value = null
    emit('open', item)
    return
  }
  if (!item.accessible || !item.targetRoute) return
  openKind.value = null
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
          { 'is-failed': group.failed },
        ]"
        :title="group.title"
        :aria-label="group.title"
        :aria-expanded="openKind === group.kind"
        @click.stop="handleClick(group)"
      >
        <i :class="group.icon" aria-hidden="true" />
        <span class="im-conv-label">{{ group.shortLabel }}</span>
        <span v-if="group.items.length > 1" class="im-conv-count">×{{ group.items.length }}</span>
      </button>

    <WaoPopover
      v-if="activeGroup && activeAnchor"
      :anchor="activeAnchor"
      width="min(300px, calc(100vw - 24px))"
      align-start
      class="im-conv-popover"
      :aria-label="META[activeGroup.kind].full + '转存记录'"
      @close="openKind = null"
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
              <time v-if="entry.createdAt">{{ formatTime(entry.createdAt) }}</time>
              <span class="im-conv-pop-action">查看</span>
            </span>
          </button>
          <button
            v-else-if="canDirectJumpOrca(entry)"
            type="button"
            class="im-conv-pop-item is-link"
            @click="openFromPopover(entry)"
          >
            <span class="im-conv-pop-main">{{ itemSummary(entry) }}</span>
            <span class="im-conv-pop-meta">
              <time v-if="entry.updatedAt || entry.createdAt">
                {{ formatTime(entry.updatedAt || entry.createdAt) }}
              </time>
              <span class="im-conv-pop-action">打开 Orca</span>
            </span>
          </button>
          <div v-else class="im-conv-pop-item">
            <span class="im-conv-pop-main">{{ itemSummary(entry) }}</span>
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
              v-if="entry.kind === 'orca' && entry.mine && !hasOrcaBridge()"
              class="im-conv-pop-hint"
            >
              请在 Mac 客户端点击直达 Orca
            </p>
            <div class="im-conv-pop-meta">
              <time v-if="entry.updatedAt || entry.createdAt">
                {{ formatTime(entry.kind === 'orca' ? entry.updatedAt || entry.createdAt : entry.createdAt) }}
              </time>
              <div
                v-if="canJumpOrca(entry) || matchingDispatch(entry)?.status === 'queued'"
                class="im-conv-pop-actions"
              >
                <WaoButton
                  v-if="canJumpOrca(entry)"
                  size="small"
                  @click.stop="openFromPopover(entry)"
                >
                  打开 Orca
                </WaoButton>
                <WaoButton
                  v-if="matchingDispatch(entry)?.status === 'queued'"
                  size="small"
                  :loading="cancelBusyId === matchingDispatch(entry)?.id"
                  @click.stop="handleCancelDispatch(matchingDispatch(entry)!)"
                >
                  取消排队
                </WaoButton>
              </div>
            </div>
          </div>
        </template>
        <p v-if="cancelError" class="im-conv-pop-error" role="alert">{{ cancelError }}</p>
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
  transition: border-color 0.15s ease, background-color 0.15s ease;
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
  gap: var(--wao-radius-checkbox);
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
.im-conv-pop-main {
  overflow-wrap: anywhere;
}
.im-conv-pop-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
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
  flex-shrink: 0;
  gap: var(--wao-space-1);
}
</style>
