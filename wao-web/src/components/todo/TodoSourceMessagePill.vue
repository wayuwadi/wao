<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { fetchTaskSourceMessage, type TaskSourceMessage } from '@/api/board'

const props = defineProps<{
  taskId: string
  /** 可选外部注入来源数据（便于预览/单测复用）；未传时自动实时查询后端。 */
  source?: TaskSourceMessage | null
}>()

const emit = defineEmits<{
  navigate: [source: TaskSourceMessage]
}>()

const router = useRouter()
const loaded = ref<TaskSourceMessage | null>(null)
let requestSeq = 0

async function refresh(id: string) {
  const token = ++requestSeq
  if (!id.trim()) {
    loaded.value = null
    return
  }
  try {
    const result = await fetchTaskSourceMessage(id)
    if (token === requestSeq) loaded.value = result
  } catch {
    if (token === requestSeq) loaded.value = null
  }
}

watch(
  () => [props.taskId, props.source] as const,
  ([id, external]) => {
    if (external !== undefined) {
      requestSeq++
      loaded.value = external
      return
    }
    loaded.value = null
    void refresh(id)
  },
  { immediate: true },
)

const activeSource = computed<TaskSourceMessage | null>(() =>
  props.source !== undefined ? props.source : loaded.value,
)

const canJump = computed(
  () => Boolean(activeSource.value?.accessible && activeSource.value.roomId && activeSource.value.seq),
)

const roomTitleText = computed(() => activeSource.value?.roomTitle?.trim() || '会话')

const tooltipText = computed(() => {
  const item = activeSource.value
  if (!item) return ''
  if (!canJump.value) {
    if (item.reason === 'deleted') return '原聊天消息已删除，暂不可跳转'
    return item.reason === 'recalled'
      ? '原聊天消息已撤回，暂不可跳转'
      : '你已退出原会话或暂无查看权限'
  }
  return item.snippet
    ? `来自「${roomTitleText.value}」：${item.snippet}`
    : `跳回「${roomTitleText.value}」的原消息上下文`
})

const mutedLabel = computed(() => {
  if (activeSource.value?.reason === 'deleted') {
    return '原聊天消息已删除 · 暂不可跳转'
  }
  return activeSource.value?.reason === 'recalled'
    ? '原聊天消息已撤回 · 暂不可跳转'
    : '来自聊天消息 · 当前无权查看原会话'
})

async function jumpToSource() {
  const item = activeSource.value
  if (!item?.accessible || !item.roomId || !item.seq) return
  emit('navigate', item)
  await router.push({
    name: 'communication',
    query: {
      room: item.roomId,
      message: String(item.seq),
    },
  })
}
</script>

<template>
  <div v-if="activeSource" class="todo-source-pill-row">
    <button
      v-if="canJump"
      type="button"
      class="todo-source-pill is-accessible"
      :title="tooltipText"
      :aria-label="`来自「${roomTitleText}」的消息，跳回上下文`"
      @click="jumpToSource"
    >
      <i class="ri-chat-3-line todo-source-pill-icon" aria-hidden="true" />
      <span class="todo-source-pill-prefix">来自「</span>
      <span class="todo-source-pill-room">{{ roomTitleText }}</span>
      <span class="todo-source-pill-suffix">」的消息</span>
      <span class="todo-source-pill-dot" aria-hidden="true">·</span>
      <span class="todo-source-pill-action">跳回上下文</span>
      <i class="ri-arrow-right-up-line todo-source-pill-arrow" aria-hidden="true" />
    </button>
    <span
      v-else
      class="todo-source-pill is-muted"
      role="note"
      :title="tooltipText"
    >
      <i class="ri-chat-off-line todo-source-pill-icon" aria-hidden="true" />
      <span class="todo-source-pill-muted-text">{{ mutedLabel }}</span>
    </span>
  </div>
</template>

<style scoped>
.todo-source-pill-row {
  display: flex;
  align-items: center;
  min-width: 0;
  max-width: 100%;
  margin-bottom: var(--wao-space-1);
}

.todo-source-pill {
  display: inline-flex;
  align-items: center;
  min-width: 0;
  max-width: 100%;
  box-sizing: border-box;
  gap: 4px;
  padding: 4px 10px;
  border-radius: var(--wao-radius-pill);
  border: 1px solid var(--wao-primary-line);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-family: var(--wao-font);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-body);
  line-height: var(--wao-line-heading);
  text-align: left;
  transition:
    background-color 0.16s ease,
    border-color 0.16s ease,
    color 0.16s ease;
}

.todo-source-pill.is-accessible {
  cursor: pointer;
}

.todo-source-pill.is-accessible:hover {
  background: var(--wao-primary-soft-2);
  border-color: var(--wao-primary);
  color: var(--wao-primary-text);
}

.todo-source-pill.is-accessible:focus-visible {
  outline: none;
  box-shadow: var(--wao-focus-ring);
}

.todo-source-pill.is-muted {
  border-color: var(--wao-line);
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
  cursor: default;
}

.todo-source-pill-icon,
.todo-source-pill-arrow {
  flex: 0 0 auto;
  font-size: var(--wao-font-help);
  line-height: 1;
}

.todo-source-pill-prefix,
.todo-source-pill-suffix,
.todo-source-pill-dot,
.todo-source-pill-action {
  flex: 0 0 auto;
  white-space: nowrap;
}

.todo-source-pill-room {
  min-width: 0;
  max-width: 16ch;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: var(--wao-weight-heading);
}

.todo-source-pill-dot {
  opacity: 0.6;
}

.todo-source-pill-action {
  font-weight: var(--wao-weight-heading);
}

.todo-source-pill-muted-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

@media (max-width: 640px) {
  .todo-source-pill {
    padding: 5px 10px;
  }

  .todo-source-pill-room {
    max-width: 10ch;
  }
}

@media (prefers-reduced-motion: reduce) {
  .todo-source-pill {
    transition: none;
  }
}
</style>
