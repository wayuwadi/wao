<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  syncTopicToOrca,
  updateTopic,
  type OrcaTriggerPolicy,
  type Room,
  type TopicMetaDto,
  type TopicStatus,
} from '@/api/conversations'
import { toast } from '@/composables/toast'
import WaoPopover from '@/components/ui/WaoPopover.vue'

const props = defineProps<{
  room: Room
  topic: TopicMetaDto
  memberId: string
}>()

const emit = defineEmits<{
  'open-parent': [parentRoomId: string, sourceSeq?: number]
  updated: [topic: TopicMetaDto]
}>()

const STATUS_OPTIONS: ReadonlyArray<{ value: TopicStatus; label: string }> = [
  { value: 'open', label: '进行中' },
  { value: 'needs_user', label: '待确认' },
  { value: 'resolved', label: '已完成' },
]

const POLICY_OPTIONS: ReadonlyArray<{ value: OrcaTriggerPolicy; label: string }> = [
  { value: 'owner_only', label: '仅属主触发' },
  { value: 'mention_only', label: '仅 @Bot 触发' },
  { value: 'all_participants', label: '所有成员触发' },
]

const busy = ref(false)
const syncing = ref(false)
const moreOpen = ref(false)
const moreAnchor = ref<HTMLElement>()

const isOwner = computed(
  () => Boolean(props.topic.orcaOwnerMemberId && props.topic.orcaOwnerMemberId === props.memberId),
)
const hasOrcaBot = computed(() => Boolean(props.topic.orcaBotId || props.topic.orcaBotName))
const hasUnsyncedMessages = computed(
  () =>
    isOwner.value &&
    hasOrcaBot.value &&
    props.room.lastSeq > (props.topic.lastDispatchedSeq ?? 0),
)
const firstSourceSeq = computed(() => props.topic.sourceSeqs?.[0])

async function openOrcaBot() {
  if (!hasOrcaBot.value) {
    toast('当前话题尚未关联 Orca Bot', 'ri-information-line')
    return
  }
  const bridge = window.waoOrcaBridge
  if (!bridge?.openBot) {
    toast('请在 Mac 客户端点击直达 Orca 对话', 'ri-information-line')
    return
  }
  try {
    await bridge.openBot({
      botId: props.topic.orcaBotId || undefined,
      botName: props.topic.orcaBotName || undefined,
      chatId: props.topic.orcaChatId || undefined,
    })
  } catch (error) {
    const msg = error instanceof Error ? error.message : '打开 Orca 失败，请确认 Orca 正在运行'
    toast(msg || '打开 Orca 失败，请确认 Orca 正在运行', 'ri-error-warning-line')
  }
}

async function patchTopic(patch: Parameters<typeof updateTopic>[1], successText: string) {
  if (busy.value) return
  busy.value = true
  try {
    const updated = await updateTopic(props.room.id, patch)
    emit('updated', updated)
    toast(successText, 'ri-checkbox-circle-line')
  } catch (error) {
    const err = error as { response?: { data?: { message?: string } }; message?: string }
    toast(err?.response?.data?.message || err?.message || '更新话题失败', 'ri-error-warning-line')
  } finally {
    busy.value = false
  }
}

function onStatusChange(event: Event) {
  const next = (event.target as HTMLSelectElement).value as TopicStatus
  if (next === props.topic.status) return
  const label = STATUS_OPTIONS.find((item) => item.value === next)?.label ?? next
  void patchTopic({ status: next }, `话题状态已更新为「${label}」`)
}

function toggleAutoDispatch() {
  if (!isOwner.value) return
  const next = !props.topic.orcaAutoDispatch
  void patchTopic(
    { orcaAutoDispatch: next },
    next ? '已开启自动转发给 Orca' : '已暂停自动转发给 Orca',
  )
}

function onPolicyChange(event: Event) {
  if (!isOwner.value) return
  const next = (event.target as HTMLSelectElement).value as OrcaTriggerPolicy
  if (next === props.topic.orcaTriggerPolicy) return
  const label = POLICY_OPTIONS.find((item) => item.value === next)?.label ?? next
  void patchTopic({ orcaTriggerPolicy: next }, `唤醒策略已切换为「${label}」`)
}

async function handleSyncToOrca() {
  if (!isOwner.value || syncing.value) return
  syncing.value = true
  try {
    await syncTopicToOrca(props.room.id, {})
    toast('已将最新增量消息同步给 Orca', 'ri-checkbox-circle-line')
    emit('updated', {
      ...props.topic,
      lastDispatchedSeq: props.room.lastSeq,
    })
  } catch (error) {
    const err = error as { response?: { data?: { message?: string } }; message?: string }
    toast(err?.response?.data?.message || err?.message || '同步给 Orca 失败', 'ri-error-warning-line')
  } finally {
    syncing.value = false
  }
}
</script>

<template>
  <div class="topic-ctx-bar" role="region" aria-label="话题上下文操作栏">
    <div class="topic-ctx-left">
      <button
        v-if="topic.parentRoomId"
        type="button"
        class="topic-ctx-link"
        title="返回来源会话"
        @click="emit('open-parent', topic.parentRoomId, firstSourceSeq)"
      >
        <i class="ri-arrow-left-line" aria-hidden="true" />
        <span class="topic-ctx-clip">源自 {{ topic.parentRoomTitle || '原会话' }}</span>
      </button>

      <button
        v-if="hasOrcaBot"
        type="button"
        class="topic-ctx-orca-pill"
        :title="topic.orcaChatId ? '在 Orca 中打开对应持久对话' : '在 Orca 中打开该机器人'"
        @click="openOrcaBot"
      >
        <i class="ri-flashlight-line" aria-hidden="true" />
        <span>{{ topic.orcaBotName || 'Orca Bot' }}</span>
      </button>
    </div>

    <div class="topic-ctx-right">
      <select
        class="topic-ctx-select"
        :class="`is-${topic.status}`"
        :value="topic.status"
        :disabled="busy"
        aria-label="话题状态"
        @change="onStatusChange"
      >
        <option v-for="opt in STATUS_OPTIONS" :key="opt.value" :value="opt.value">
          {{ opt.label }}
        </option>
      </select>

      <button
        v-if="hasUnsyncedMessages"
        type="button"
        class="topic-ctx-sync-btn"
        :disabled="syncing"
        @click="handleSyncToOrca"
      >
        <i class="ri-refresh-line" aria-hidden="true" />
        {{ syncing ? '同步中…' : '同步给 Orca' }}
      </button>

      <button
        v-if="isOwner && hasOrcaBot"
        ref="moreAnchor"
        type="button"
        class="topic-ctx-more-btn"
        title="话题与 Orca 管理"
        aria-label="话题管理"
        aria-haspopup="dialog"
        :aria-expanded="moreOpen"
        @click="moreOpen = !moreOpen"
      >
        <i class="ri-more-fill" aria-hidden="true" />
      </button>

      <WaoPopover
        v-if="isOwner && hasOrcaBot && moreOpen && moreAnchor"
        :anchor="moreAnchor"
        width="min(280px, calc(100vw - 24px))"
        class="topic-ctx-popover"
        aria-label="话题与 Orca 管理"
        @close="moreOpen = false"
      >
        <div class="topic-ctx-menu">
          <div class="topic-ctx-menu-head">话题与 Orca 设置</div>

          <button
            type="button"
            class="topic-ctx-toggle"
            role="switch"
            :aria-checked="topic.orcaAutoDispatch"
            :disabled="busy"
            title="属主发消息时是否自动转发给 Orca"
            @click="toggleAutoDispatch"
          >
            <span class="topic-ctx-toggle-text">
              <strong>自动转发</strong>
              <small>属主发消息时自动转发给 Orca</small>
            </span>
            <span class="topic-ctx-dot" :class="{ on: topic.orcaAutoDispatch }" aria-hidden="true" />
          </button>

          <label class="topic-ctx-menu-field">
            <span>唤醒策略</span>
            <select
              class="topic-ctx-select topic-ctx-menu-select"
              :value="topic.orcaTriggerPolicy"
              :disabled="busy"
              aria-label="Orca 唤醒策略"
              @change="onPolicyChange"
            >
              <option v-for="opt in POLICY_OPTIONS" :key="opt.value" :value="opt.value">
                {{ opt.label }}
              </option>
            </select>
          </label>

          <button
            type="button"
            class="topic-ctx-menu-sync"
            :disabled="syncing"
            @click="handleSyncToOrca"
          >
            <i class="ri-refresh-line" aria-hidden="true" />
            <span>{{ syncing ? '同步中…' : '手动同步给 Orca' }}</span>
          </button>
        </div>
      </WaoPopover>
    </div>
  </div>
</template>

<style scoped>
.topic-ctx-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--wao-space-1);
  padding: var(--wao-space-1) var(--wao-space-2);
  border-bottom: 1px solid var(--wao-line);
  background: var(--wao-bg-sub);
  font-size: var(--wao-font-caption);
}
.topic-ctx-left,
.topic-ctx-right {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}
.topic-ctx-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 220px;
  min-height: 26px;
  padding: 2px 8px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-family: inherit;
  font-size: var(--wao-font-caption);
  cursor: pointer;
}
.topic-ctx-link:hover {
  border-color: var(--wao-primary);
  color: var(--wao-primary-text);
}
.topic-ctx-clip {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.topic-ctx-orca-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 26px;
  padding: 2px 10px;
  border: 1px solid var(--wao-conv-orca-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-conv-orca-bg);
  color: var(--wao-conv-orca-fg);
  font-family: inherit;
  font-size: var(--wao-font-caption);
  font-weight: 600;
  cursor: pointer;
}
.topic-ctx-orca-pill:hover {
  border-color: var(--wao-conv-orca-fg);
}
.topic-ctx-select {
  min-height: 26px;
  padding: 2px 8px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-family: inherit;
  font-size: var(--wao-font-caption);
  cursor: pointer;
}
.topic-ctx-select.is-open {
  border-color: var(--wao-primary-line);
  background: var(--wao-primary-tint);
  color: var(--wao-primary-text);
}
.topic-ctx-select.is-needs_user {
  border-color: var(--wao-warning-line);
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
}
.topic-ctx-select.is-resolved {
  border-color: var(--wao-success-line);
  background: var(--wao-success-bg);
  color: var(--wao-success-strong);
}
.topic-ctx-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  width: 100%;
  min-height: 36px;
  padding: 6px 8px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text);
  font-family: inherit;
  font-size: var(--wao-font-help);
  text-align: start;
  cursor: pointer;
}
.topic-ctx-toggle:hover:not(:disabled) {
  border-color: var(--wao-primary-line);
  background: var(--wao-bg-hover);
}
.topic-ctx-toggle-text {
  display: grid;
  gap: 2px;
  min-width: 0;
}
.topic-ctx-toggle-text strong {
  font-size: var(--wao-font-help);
  font-weight: 600;
  color: var(--wao-text);
}
.topic-ctx-toggle-text small {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.topic-ctx-dot {
  flex-shrink: 0;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: var(--wao-text-faint);
}
.topic-ctx-dot.on {
  background: var(--wao-success);
}
.topic-ctx-more-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 26px;
  padding: 0;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-family: inherit;
  font-size: var(--wao-font-body);
  cursor: pointer;
}
.topic-ctx-more-btn:hover {
  border-color: var(--wao-primary);
  color: var(--wao-primary-text);
}
.topic-ctx-more-btn:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
}
.topic-ctx-menu {
  display: grid;
  gap: var(--wao-space-1);
  padding: 4px;
}
.topic-ctx-menu-head {
  padding-bottom: 6px;
  border-bottom: 1px solid var(--wao-line);
  color: var(--wao-text);
  font-size: var(--wao-font-help);
  font-weight: 600;
}
.topic-ctx-menu-field {
  display: grid;
  gap: 4px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.topic-ctx-menu-select {
  width: 100%;
  min-height: 32px;
  font-size: var(--wao-font-help);
}
.topic-ctx-menu-sync {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
  min-height: 32px;
  padding: 4px 10px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-family: inherit;
  font-size: var(--wao-font-help);
  cursor: pointer;
}
.topic-ctx-menu-sync:hover:not(:disabled) {
  border-color: var(--wao-primary);
  color: var(--wao-primary-text);
  background: var(--wao-primary-tint);
}
.topic-ctx-menu-sync:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
.topic-ctx-sync-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 26px;
  padding: 2px 10px;
  border: 1px solid var(--wao-primary);
  border-radius: var(--wao-radius-control);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-family: inherit;
  font-size: var(--wao-font-caption);
  font-weight: 600;
  cursor: pointer;
}
.topic-ctx-sync-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
</style>
