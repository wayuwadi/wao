<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useInputComposition } from '@/composables/inputComposition'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import TaskLabelEditor from './TaskLabelEditor.vue'
import { priorityFeedback } from '@/composables/taskChangeFeedback'
import type { Priority } from '@/types'

const props = defineProps<{ taskId: string; subId?: string; mode: 'tags' | 'child' | 'priority' }>()
const emit = defineEmits<{ close: [] }>()
const data = useDataStore()
const session = useSessionStore()
const composition = useInputComposition()
const text = ref('')
const pendingId = ref('')
const saving = ref(false)
const error = ref('')
const priority = ref<Priority | ''>('P2')
const childInput = ref<HTMLInputElement>()
const prioritySelect = ref<HTMLSelectElement>()
const key = computed(() => `wao-quick-child:${session.userId}:${props.taskId}:${props.subId ?? ''}`)
const canSubmit = computed(() => !saving.value && (props.mode !== 'child' || !!text.value.trim()))

function focusControl() {
  void nextTick(() => {
    if (props.mode === 'child' && childInput.value && !childInput.value.disabled) {
      childInput.value.focus()
    } else if (props.mode === 'priority' && prioritySelect.value && !prioritySelect.value.disabled) {
      prioritySelect.value.focus()
    }
  })
}

watch(
  () => [key.value, props.mode],
  () => {
    error.value = ''
    pendingId.value = ''
    text.value = ''
    priority.value = props.subId
      ? data.subById(props.taskId, props.subId)?.pr ?? ''
      : data.taskById(props.taskId)?.pr ?? 'P2'
    if (props.mode === 'child') {
      try {
        const draft = JSON.parse(localStorage.getItem(key.value) || 'null')
        text.value = draft?.text || ''
        pendingId.value = draft?.id || ''
      } catch {
        error.value = '草稿读取失败，请保持窗口打开'
      }
    }
    focusControl()
  },
  { immediate: true },
)

function handleClose() {
  if (saving.value) return
  emit('close')
}

function handleWindowKeydown(event: KeyboardEvent) {
  if (event.defaultPrevented || composition.guard(event)) return
  if (event.key === 'Escape') {
    if (saving.value) return
    event.preventDefault()
    handleClose()
    return
  }
  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && props.mode !== 'tags' && canSubmit.value) {
    event.preventDefault()
    void save()
  }
}

onMounted(() => {
  window.addEventListener('keydown', handleWindowKeydown)
  focusControl()
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleWindowKeydown)
})

function protect() {
  try {
    localStorage.setItem(key.value, JSON.stringify({ text: text.value, id: pendingId.value }))
  } catch {
    error.value = '本机草稿无法保存，请保持窗口打开'
  }
}

async function save() {
  if (saving.value || composition.active()) return
  const previousPriority = props.subId
    ? data.subById(props.taskId, props.subId)?.pr
    : data.taskById(props.taskId)?.pr
  saving.value = true
  error.value = ''
  try {
    if (!data.taskById(props.taskId) || (props.subId && !data.subById(props.taskId, props.subId))) {
      throw new Error('任务已不存在，请重新打开')
    }
    if (props.mode === 'child') {
      if (data.taskConflicts[props.taskId]) throw new Error('任务有版本冲突，请先处理冲突后再添加，草稿已保留')
      if (!text.value.trim()) return
      if (!pendingId.value) pendingId.value = data.addSub(props.taskId, text.value.trim(), props.subId) || ''
      if (!pendingId.value) throw new Error('未能添加子任务')
      protect()
    } else if (props.mode === 'priority') {
      if (props.subId) data.updateSub(props.taskId, props.subId, { pr: priority.value || undefined })
      else if (priority.value) data.patchTask(props.taskId, { pr: priority.value })
    }
    await data.flushTask(props.taskId)
    if (data.taskSaveState(props.taskId) === 'error') throw new Error('保存失败，修改已保留，请重试')
    if (props.mode === 'child') localStorage.removeItem(key.value)
    if (props.mode === 'priority') {
      priorityFeedback(props.taskId, props.subId, previousPriority, priority.value || undefined)
    }
    emit('close')
  } catch (e: unknown) {
    error.value = e instanceof Error && e.message ? e.message : '保存失败，请重试'
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <SettingsDialogShell
    :title="mode === 'tags' ? '设置标签' : mode === 'child' ? '添加子任务' : '修改优先级'"
    appearance="compact"
    :width="mode === 'child' ? '380px' : '420px'"
    height="auto"
    :close-disabled="saving"
    @close="handleClose"
  >
    <div class="quick-action" :class="{ 'quick-child': mode === 'child' }">
      <TaskLabelEditor v-if="mode === 'tags'" :task-id="taskId" :sub-id="subId" auto-open inline @done="emit('close')" />
      <form v-else class="quick-form" @submit.prevent="save">
        <input
          v-if="mode === 'child'"
          ref="childInput"
          v-model="text"
          aria-label="子任务标题"
          placeholder="输入子任务标题"
          :disabled="saving || !!pendingId"
          autofocus
          @input="protect"
          @compositionstart="composition.start"
          @compositionend="composition.end"
          @keydown="composition.guard"
        />
        <label v-else class="priority-field">
          <span class="field-label">优先级</span>
          <select ref="prioritySelect" v-model="priority" aria-label="优先级" autofocus :disabled="saving">
            <option v-if="subId" value="">跟随父任务</option>
            <option value="P0">P0 · 最高</option>
            <option value="P1">P1 · 高</option>
            <option value="P2">P2 · 中</option>
            <option value="P3">P3 · 低</option>
          </select>
        </label>
        <p v-if="error" role="alert" class="error">{{ error }}</p>
        <footer class="quick-footer">
          <WaoButton type="button" variant="secondary" :disabled="saving" @click="handleClose">取消</WaoButton>
          <WaoButton type="submit" variant="primary" :loading="saving" :disabled="!canSubmit">
            {{ saving ? '保存中…' : pendingId ? '重试保存' : '保存' }}
          </WaoButton>
        </footer>
      </form>
    </div>
  </SettingsDialogShell>
</template>

<style scoped>
.quick-action {
  padding: 0 var(--wao-space-3) var(--wao-space-3);
  font: 400 var(--wao-font-body) / 1.5 var(--wao-font);
}

.quick-form,
.priority-field {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-2);
}

.priority-field {
  gap: 6px;
}

.field-label {
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
}

input,
select {
  width: 100%;
  min-height: var(--wao-control-height);
  box-sizing: border-box;
  padding: var(--wao-space-1) var(--wao-space-2);
  font: inherit;
  color: var(--wao-text);
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
}

input:focus-visible,
select:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}

.quick-footer {
  display: flex;
  justify-content: flex-end;
  gap: var(--wao-space-1);
}

.error {
  margin: 0;
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-help);
}

@media (max-width: 650px) {
  .quick-action {
    padding-inline: var(--wao-space-2);
  }
}
</style>
