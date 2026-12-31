<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { saveTaskTemplate, type TaskTemplateContent } from '@/api/taskTemplates'
import { taskTemplateSnapshot } from '@/utils/taskTemplate'
import { toast } from '@/composables/toast'
import { useInputComposition } from '@/composables/inputComposition'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'

const props = defineProps<{ taskId: string; subId?: string }>()
const emit = defineEmits<{ close: [] }>()
const data = useDataStore()
const session = useSessionStore()
const composition = useInputComposition()
const accountId = session.account?.accountId ?? ''
const owner = `${accountId}:${session.userId}`
const key = `wao-task-template-save:${owner}:${props.taskId}:${props.subId ?? ''}`
const keyPrefix = `${key}:`
const name = ref('')
const nameInput = ref<HTMLInputElement>()
const error = ref('')
const saving = ref(false)
const draftProblem = ref(false)
const draftProtected = ref(true)
const pending = ref<{ id: string; content: TaskTemplateContent } | null>(null)
const pendingKey = ref('')
let source: TaskTemplateContent | null = null

const closeDisabled = computed(() => saving.value || (!!pending.value && !draftProtected.value))
const canSubmit = computed(
  () => !saving.value && !draftProblem.value && !!name.value.trim() && (!!source || !!pending.value),
)

function loadPending() {
  try {
    const keys = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index))
      .filter((item): item is string => !!item && (item === key || item.startsWith(keyPrefix)))
      .sort()
    const storedKey = keys[0]
    pendingKey.value = storedKey ?? ''
    if (!storedKey) {
      pending.value = null
      draftProblem.value = false
      return
    }
    const saved = localStorage.getItem(storedKey)
    if (!saved) throw new Error('本机模板草稿无法读取，请先清除草稿。')
    const value = JSON.parse(saved)
    if (
      !/^[a-f0-9]{32}$/.test(value?.id) ||
      !value.content ||
      typeof value.content.name !== 'string' ||
      !Array.isArray(value.content.steps) ||
      (storedKey !== key && storedKey !== `${keyPrefix}${value.id}`)
    ) {
      throw new Error('本机模板草稿无法读取，请先清除草稿。')
    }
    pending.value = value
    name.value = value.content.name
    draftProblem.value = false
  } catch (e) {
    pending.value = null
    draftProblem.value = true
    error.value = e instanceof Error ? e.message : '本机模板草稿无法读取，请保持窗口打开。'
  }
}

loadPending()
if (!pending.value && !draftProblem.value) {
  try {
    source = taskTemplateSnapshot(data.tasks, props.taskId, props.subId)
    name.value = source.name.slice(0, 128)
  } catch (e) {
    draftProblem.value = true
    error.value = e instanceof Error ? e.message : '任务内容无法读取。'
  }
}

watch([() => session.userId, () => session.account?.accountId], () => emit('close'), { flush: 'sync' })

function handleClose() {
  if (closeDisabled.value) return
  emit('close')
}

function handleWindowKeydown(event: KeyboardEvent) {
  if (event.defaultPrevented || composition.guard(event)) return
  if (event.key === 'Escape') {
    if (closeDisabled.value) return
    event.preventDefault()
    handleClose()
    return
  }
  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && canSubmit.value) {
    event.preventDefault()
    void save()
  }
}

onMounted(() => {
  window.addEventListener('keydown', handleWindowKeydown)
  void nextTick(() => {
    const el = nameInput.value
    if (el && !el.disabled) el.focus()
  })
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleWindowKeydown)
})

function discard() {
  try {
    if (draftProtected.value && pendingKey.value) {
      const raw = localStorage.getItem(pendingKey.value)
      if (pending.value && raw && JSON.parse(raw).id !== pending.value.id) {
        throw new Error('模板草稿已变化，请重新打开。')
      }
      localStorage.removeItem(pendingKey.value)
    }
    pending.value = null
    error.value = ''
    draftProtected.value = true
    loadPending()
    if (!pending.value && !draftProblem.value) {
      source = taskTemplateSnapshot(data.tasks, props.taskId, props.subId)
      name.value = source.name.slice(0, 128)
    }
  } catch {
    error.value = '无法清除本机草稿，请保持窗口打开。'
  }
}

async function save() {
  if (saving.value || !name.value.trim()) return
  error.value = ''
  if (!pending.value) {
    if (!source) {
      error.value = '任务已不可用，请重新打开。'
      return
    }
    pending.value = { id: crypto.randomUUID().replace(/-/g, ''), content: { ...source, name: name.value.trim() } }
    pendingKey.value = `${keyPrefix}${pending.value.id}`
  }
  const snapshot = pending.value
  const requestKey = pendingKey.value
  try {
    localStorage.setItem(requestKey, JSON.stringify(snapshot))
    draftProtected.value = true
  } catch {
    draftProtected.value = false
    error.value = '本机草稿无法保存，模板尚未提交；请保持窗口打开并重试。'
    return
  }
  saving.value = true
  try {
    await saveTaskTemplate(snapshot.id, snapshot.content, accountId)
    if (owner !== `${session.account?.accountId ?? ''}:${session.userId}`) return
    try {
      const stored = localStorage.getItem(requestKey)
      if (stored && JSON.parse(stored).id === snapshot.id) localStorage.removeItem(requestKey)
    } catch {
      /* same operation ID remains safe to retry */
    }
    toast('任务模板已保存', 'ri-check-line')
    loadPending()
    if (!pending.value && !draftProblem.value) emit('close')
  } catch (e) {
    if (owner === `${session.account?.accountId ?? ''}:${session.userId}`) {
      error.value =
        e instanceof Error && e.message.includes('模板已删除')
          ? e.message
          : `${e instanceof Error && e.message ? `${e.message}。` : ''}模板尚未确认保存，请重试。`
    }
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <SettingsDialogShell
    title="保存为模板"
    appearance="compact"
    width="440px"
    height="auto"
    :close-disabled="closeDisabled"
    @close="handleClose"
  >
    <form id="task-template-save-form" class="template-form" @submit.prevent="save">
      <label class="field">
        <span class="field-label">模板名称</span>
        <input
          ref="nameInput"
          v-model="name"
          autofocus
          maxlength="128"
          placeholder="输入模板名称"
          :disabled="saving || !!pending"
          aria-label="模板名称"
          @compositionstart="composition.start"
          @compositionend="composition.end"
        />
      </label>
      <p v-if="pending || draftProblem" class="draft-notice">
        上次请求可能已成功，放弃草稿前请先核对模板列表。
      </p>
      <p v-if="error" role="alert" class="error">{{ error }}</p>
    </form>
    <template #footer>
      <div class="template-actions">
        <WaoButton v-if="(pending || draftProblem) && !saving" type="button" variant="ghost" @click="discard">
          放弃本次草稿
        </WaoButton>
        <WaoButton type="button" variant="secondary" :disabled="closeDisabled" @click="handleClose">
          关闭
        </WaoButton>
        <WaoButton
          type="submit"
          form="task-template-save-form"
          variant="primary"
          :loading="saving"
          :disabled="!canSubmit"
        >
          {{ pending ? '重试保存' : '保存模板' }}
        </WaoButton>
      </div>
    </template>
  </SettingsDialogShell>
</template>

<style scoped>
.template-form {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-2);
  padding: 0 var(--wao-space-3) var(--wao-space-2);
}

.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.field-label {
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
}

input {
  min-width: 0;
  min-height: var(--wao-control-height);
  box-sizing: border-box;
  padding: var(--wao-space-1) var(--wao-space-2);
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font: inherit;
}

input:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}

.draft-notice {
  margin: 0;
  padding: var(--wao-space-1) var(--wao-space-2);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
}

.error {
  margin: 0;
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-help);
}

.template-actions {
  display: flex;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: var(--wao-space-1);
}
</style>
