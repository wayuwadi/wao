<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue'
import type { ConfirmAction } from '@/composables/confirmAction'
import SettingsDialogShell from './SettingsDialogShell.vue'
import WaoButton from './WaoButton.vue'

const props = defineProps<{ action: ConfirmAction; theme?: 'light' | 'dark' }>()
const emit = defineEmits<{ close: [] }>()
const busy = ref(false)
const error = ref('')
let alive = true
onBeforeUnmount(() => { alive = false })
async function submit() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await props.action.run()
    if (alive) emit('close')
  } catch (cause) {
    if (alive) error.value = cause instanceof Error ? cause.message : '操作未完成，请稍后重试。'
  } finally {
    if (alive) busy.value = false
  }
}
</script>

<template>
  <SettingsDialogShell
    v-if="action.minimal"
    :title="action.title"
    :theme="theme"
    width="420px"
    height="auto"
    appearance="frameless"
    :close-disabled="busy"
    @close="!busy && emit('close')"
  >
    <div class="minimal-confirm">
      <div class="minimal-confirm-body">
        <i class="ri-error-warning-line minimal-confirm-icon" aria-hidden="true" />
        <div class="minimal-confirm-copy">
          <p class="minimal-confirm-text">{{ action.description }}</p>
          <p v-if="error" class="confirmation-error" role="alert">{{ error }}</p>
        </div>
      </div>
      <div class="confirmation-actions minimal-confirm-actions">
        <WaoButton :disabled="busy" @click="emit('close')">{{ error ? '关闭' : '取消' }}</WaoButton>
        <WaoButton
          :variant="action.confirmVariant ?? (action.danger === false ? 'primary' : 'success')"
          :loading="busy"
          @click="submit"
        >{{ busy ? '正在处理…' : error ? '重试' : action.confirmLabel || '确认' }}</WaoButton>
      </div>
    </div>
  </SettingsDialogShell>
  <SettingsDialogShell v-else :title="action.title" :theme="theme" width="480px" height="auto" :icon="action.danger === false ? 'ri-question-line' : 'ri-delete-bin-line'" :close-disabled="busy" @close="!busy && emit('close')">
    <div class="confirmation-copy">
      <p>{{ action.description }}</p>
      <p v-if="error" class="confirmation-error" role="alert">{{ error }}</p>
    </div>
    <template #footer>
      <div class="confirmation-actions">
        <WaoButton :disabled="busy" @click="emit('close')">{{ error ? '关闭' : '取消' }}</WaoButton>
        <WaoButton :variant="action.confirmVariant ?? (action.danger === false ? 'primary' : 'danger')" :loading="busy" @click="submit">{{ busy ? '正在处理…' : error ? '重试' : action.confirmLabel || '确认删除' }}</WaoButton>
      </div>
    </template>
  </SettingsDialogShell>
</template>

<style scoped>
.confirmation-copy { padding: var(--wao-space-3); font-size: var(--wao-font-body); overflow-wrap: anywhere; }
.confirmation-copy p { margin: 0; white-space: pre-line; }
.confirmation-copy .confirmation-error,
.minimal-confirm-copy .confirmation-error { margin-top: var(--wao-space-1); color: var(--wao-danger-strong); font-size: var(--wao-font-help); }
.confirmation-actions { display: flex; justify-content: flex-end; flex-wrap: wrap; gap: var(--wao-space-1); }
.minimal-confirm { padding: var(--wao-space-3); display: flex; flex-direction: column; gap: var(--wao-space-3); }
.minimal-confirm-body { display: flex; align-items: flex-start; gap: 12px; }
.minimal-confirm-icon { flex: none; margin-top: 1px; color: var(--wao-warning); font-size: var(--wao-font-title); line-height: 1; }
.minimal-confirm-copy { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.minimal-confirm-text { margin: 0; color: var(--wao-text); font-size: var(--wao-font-section); font-weight: 500; line-height: 1.5; }
.minimal-confirm-actions { margin-top: 4px; }
</style>
