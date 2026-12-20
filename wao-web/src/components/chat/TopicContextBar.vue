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

      <template v-if="isOwner && hasOrcaBot">
        <button
          type="button"
          class="topic-ctx-toggle"
          role="switch"
          :aria-checked="topic.orcaAutoDispatch"
          :disabled="busy"
          title="属主发消息时是否自动转发给 Orca"
          @click="toggleAutoDispatch"
        >
          <span class="topic-ctx-dot" :class="{ on: topic.orcaAutoDispatch }" aria-hidden="true" />
          自动转发
        </button>

        <select
          class="topic-ctx-select"
          :value="topic.orcaTriggerPolicy"
          :disabled="busy"
          aria-label="Orca 唤醒策略"
          @change="onPolicyChange"
        >
          <option v-for="opt in POLICY_OPTIONS" :key="opt.value" :value="opt.value">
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
      </template>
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
  display: inline-flex;
  align-items: center;
  gap: 5px;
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
.topic-ctx-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--wao-text-faint);
}
.topic-ctx-dot.on {
  background: var(--wao-success);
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
