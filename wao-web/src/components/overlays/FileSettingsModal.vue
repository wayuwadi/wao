<script setup lang="ts">
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import { nextTick, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { fetchFileSettings, saveFileSettings, type FileSettings } from '@/api/system'
import { toast } from '@/composables/toast'

const emit = defineEmits<{
  close: []
  saved: [settings: FileSettings]
}>()

const form = reactive<FileSettings>({
  fileMaxMb: 200,
  imageMaxMb: 10,
  downloadCaptchaEnabled: true,
})
const loading = ref(true)
const loaded = ref(false)
const saving = ref(false)
const error = ref('')
const original = ref('')
const primaryInput = ref<HTMLInputElement | null>(null)

async function load() {
  loading.value = true
  error.value = ''
  try {
    Object.assign(form, await fetchFileSettings())
    original.value = JSON.stringify(form)
    loaded.value = true
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '文件设置读取失败，请重试'
  } finally {
    loading.value = false
  }
  if (loaded.value) {
    await nextTick()
    primaryInput.value?.focus()
  }
}

async function save() {
  if (saving.value || !loaded.value) return
  if (
    !Number.isInteger(form.fileMaxMb) ||
    form.fileMaxMb < 1 ||
    form.fileMaxMb > 200 ||
    !Number.isInteger(form.imageMaxMb) ||
    form.imageMaxMb < 1 ||
    form.imageMaxMb > 10
  ) {
    error.value = '请输入有效上传上限：普通文件 1–200MB，图片 1–10MB'
    return
  }
  saving.value = true
  error.value = ''
  try {
    const result = await saveFileSettings({ ...form })
    Object.assign(form, result)
    emit('saved', result)
    toast('文件与图床设置已保存', 'ri-check-line')
    emit('close')
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '设置保存失败，当前输入已保留'
  } finally {
    saving.value = false
  }
}

async function close() {
  if (saving.value) return
  if (loaded.value && JSON.stringify(form) !== original.value) await save()
  else emit('close')
}

function onWindowKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.defaultPrevented) return
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
    event.preventDefault()
    void save()
  }
}

onMounted(() => {
  window.addEventListener('keydown', onWindowKeydown)
  void load()
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onWindowKeydown)
})
</script>

<template>
  <SettingsDialogShell
    title="文件与图床设置"
    :show-icon="false"
    :close-disabled="saving"
    width="680px"
    height="min(460px, calc(100dvh - 48px))"
    @close="close"
  >
    <form
      id="file-settings-form"
      class="file-settings-body"
      @submit.prevent="save"
      @keydown.ctrl.enter.prevent="save()"
      @keydown.meta.enter.prevent="save()"
    >
      <div v-if="loading" class="state" aria-busy="true"></div>
      <div v-else-if="!loaded" class="load-error" role="alert">
        <i class="ri-error-warning-line" aria-hidden="true"></i>
        <span>{{ error }}</span>
        <button type="button" @click="load">重新读取</button>
      </div>
      <template v-else>
        <div class="fields" :inert="saving || undefined">
          <label class="field-item">
            <span>普通文件上传上限</span>
            <div class="input-unit">
              <input
                ref="primaryInput"
                v-model.number="form.fileMaxMb"
                type="number"
                min="1"
                max="200"
                placeholder="1–200"
                autofocus
                required
              />
              <b>MB</b>
            </div>
          </label>
          <label class="field-item">
            <span>图床单图上传上限</span>
            <div class="input-unit">
              <input
                v-model.number="form.imageMaxMb"
                type="number"
                min="1"
                max="10"
                placeholder="1–10"
                required
              />
              <b>MB</b>
            </div>
          </label>
          <label class="switch-row">
            <input v-model="form.downloadCaptchaEnabled" type="checkbox" />
            <span>公开下载启用算术验证码</span>
          </label>
        </div>
        <div v-if="error" class="error" role="alert">{{ error }}</div>
      </template>
    </form>
    <template #footer>
      <div class="settings-footer">
        <span class="save-status">{{
          saving ? '正在保存…' : loaded ? '⌘/Ctrl + Enter 保存' : ''
        }}</span>
        <button type="button" class="ghost" :disabled="saving" @click="close">完成并关闭</button>
        <button
          type="submit"
          class="primary"
          form="file-settings-form"
          :disabled="loading || !loaded || saving"
        >
          {{ saving ? '保存中…' : '保存设置' }}
        </button>
      </div>
    </template>
  </SettingsDialogShell>
</template>

<style scoped>
.file-settings-body {
  padding: 24px 26px;
}
.save-status {
  margin-right: auto;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.fields {
  display: grid;
  gap: 20px;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
}
.field-item > span {
  display: block;
  margin-bottom: 8px;
  color: var(--wao-text);
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
}
.input-unit {
  display: flex;
  align-items: center;
  gap: 8px;
}
.fields input[type='number'] {
  width: 132px;
  height: 36px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font-size: var(--wao-font-body);
  padding: 0 10px;
}
.fields input[type='number']:focus {
  outline: none;
  border-color: var(--wao-primary);
  box-shadow: var(--wao-focus-ring);
}
.input-unit b {
  font-size: var(--wao-font-help);
  color: var(--wao-text-2);
  font-weight: 500;
}
.switch-row {
  grid-column: 1 / -1;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 14px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-nav);
  background: var(--wao-bg-sub);
  cursor: pointer;
}
.switch-row > input {
  margin: 0;
  accent-color: var(--wao-text-2);
}
.switch-row > span {
  color: var(--wao-text);
  font-size: var(--wao-font-help);
  font-weight: 500;
}
.state {
  min-height: 160px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
}
.load-error {
  min-height: 160px;
  display: grid;
  justify-items: center;
  align-content: center;
  gap: 8px;
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-help);
  text-align: center;
}
.load-error button {
  border: 0;
  background: transparent;
  color: inherit;
  text-decoration: underline;
  cursor: pointer;
}
.error {
  margin-top: 16px;
  padding: 10px 12px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-caption);
}
.settings-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}
.ghost,
.primary {
  height: 34px;
  padding: 0 14px;
  border-radius: var(--wao-radius-control);
  font-size: var(--wao-font-help);
  cursor: pointer;
}
.ghost {
  border: 1px solid var(--wao-line-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
}
.ghost:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.primary {
  border: 0;
  background: var(--wao-primary);
  color: var(--wao-on-primary);
  font-weight: 500;
}
.primary:hover:not(:disabled) {
  background: var(--wao-primary-hover);
}
.primary:disabled,
.ghost:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
@media (max-width: 650px) {
  .file-settings-body {
    padding: 20px 16px;
  }
  .fields {
    grid-template-columns: 1fr;
  }
  .settings-footer {
    flex-wrap: wrap;
  }
  .save-status {
    flex-basis: 100%;
  }
}
</style>
