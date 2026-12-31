<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import TaskAlarmPicker from './TaskAlarmPicker.vue'
import { useTaskAlarms } from '@/composables/taskAlarms'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'

const valid = ref(false)
const formRef = ref<HTMLElement>()
const { editor, busy, ready, error, target, close, save, refresh } = useTaskAlarms()!

function focusTimeInput() {
  if (!editor.value) return
  void nextTick(() => {
    const input = formRef.value?.querySelector<HTMLInputElement>('input')
    if (input && !input.disabled) input.focus()
  })
}

watch(
  () => [editor.value?.key, ready.value],
  ([key, isReady]) => {
    if (key && isReady) focusTimeInput()
  },
  { immediate: true },
)

function handleWindowKeydown(event: KeyboardEvent) {
  if (!editor.value || event.defaultPrevented || event.isComposing || event.keyCode === 229) return
  if (event.key === 'Escape') {
    if (busy.value) return
    event.preventDefault()
    close()
    return
  }
  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && ready.value && valid.value && !busy.value) {
    event.preventDefault()
    void save()
  }
}

onMounted(() => {
  window.addEventListener('keydown', handleWindowKeydown)
  if (editor.value && ready.value) focusTimeInput()
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleWindowKeydown)
})
</script>

<template>
  <SettingsDialogShell
    v-if="editor"
    :title="editor.expected ? '修改闹钟' : '设置闹钟'"
    appearance="compact"
    icon="ri-alarm-line"
    width="536px"
    height="auto"
    :close-disabled="busy"
    @close="close"
  >
    <div ref="formRef" class="alarm-form">
      <div class="alarm-target">
        <i class="ri-alarm-line" aria-hidden="true" />
        <strong>{{ target(editor.key).title }}</strong>
      </div>
      <TaskAlarmPicker
        :key="editor.key"
        v-model="editor.value"
        :disabled="busy || !ready"
        @valid="valid = $event"
        @submit="save()"
      />
      <div v-if="error" role="alert" class="alarm-error">
        <span>{{ error }}</span>
        <WaoButton v-if="!ready" variant="ghost" @click="refresh">重新读取</WaoButton>
      </div>
    </div>
    <template #footer>
      <div class="actions">
        <WaoButton v-if="editor.expected" class="remove" variant="ghost" :disabled="busy || !ready" @click="save(true)">
          取消闹钟
        </WaoButton>
        <WaoButton variant="secondary" :disabled="busy" @click="close">取消</WaoButton>
        <WaoButton variant="primary" :disabled="!ready || !valid" :loading="busy" @click="save()">
          保存闹钟
        </WaoButton>
      </div>
    </template>
  </SettingsDialogShell>
</template>

<style scoped>
.alarm-form {
  display: grid;
  gap: var(--wao-space-2);
  padding: 0 var(--wao-space-3) var(--wao-space-2);
  color: var(--wao-text);
}

.alarm-target {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  padding: var(--wao-space-1) var(--wao-space-2);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text);
}

.alarm-target i {
  color: var(--wao-text-2);
  flex-shrink: 0;
}

.alarm-target strong {
  overflow-wrap: anywhere;
  font-weight: var(--wao-weight-heading);
}

.alarm-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-help);
}

.actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: var(--wao-space-1);
}

.remove {
  margin-right: auto;
  color: var(--wao-danger-strong);
}

@media (max-width: 650px) {
  .alarm-form {
    padding: 0 var(--wao-space-2) var(--wao-space-2);
  }
}
</style>
