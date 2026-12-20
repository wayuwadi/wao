<script setup lang="ts">
import { computed, reactive, ref, useId, watch } from 'vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import { usePreferenceStore } from '@/stores/preferences'
import {
  DEFAULT_HOME_WAO_TIME,
  MAX_HOME_CUSTOM_COPY_LENGTH,
  WAO_TIME_END_OPTIONS,
  WAO_TIME_START_OPTIONS,
  formatWaoTimeRange,
  normalizeHomeCustomCopy,
  type HomeWaoTimeSettings,
} from '@/components/home/waoTime'

const props = defineProps<{
  open: boolean
  previewing: boolean
}>()

const emit = defineEmits<{
  close: []
  'toggle-preview': []
}>()

const preferences = usePreferenceStore()
const uid = useId()
const startSelectId = `wao-time-start-${uid}`
const endSelectId = `wao-time-end-${uid}`
const customCopyId = `wao-time-custom-copy-${uid}`

const form = reactive<HomeWaoTimeSettings>({ ...preferences.homeWaoTime })
const saving = ref(false)
const error = ref('')

watch(
  () => props.open,
  (isOpen) => {
    if (!isOpen) return
    form.enabled = preferences.homeWaoTime.enabled
    form.globalCyber = preferences.homeWaoTime.globalCyber
    form.startMinute = preferences.homeWaoTime.startMinute
    form.endMinute = preferences.homeWaoTime.endMinute
    form.copyMode = preferences.homeWaoTime.copyMode
    form.customCopy = preferences.homeWaoTime.customCopy
    error.value = ''
  },
  { immediate: true },
)

const invalidRange = computed(() => form.startMinute === form.endMinute)
const rangeSummary = computed(() => formatWaoTimeRange(form))
const crossMidnight = computed(() => form.startMinute > form.endMinute)
const customCopyCount = computed(() => form.customCopy.length)

function resetDefault() {
  if (saving.value) return
  form.enabled = DEFAULT_HOME_WAO_TIME.enabled
  form.globalCyber = DEFAULT_HOME_WAO_TIME.globalCyber
  form.startMinute = DEFAULT_HOME_WAO_TIME.startMinute
  form.endMinute = DEFAULT_HOME_WAO_TIME.endMinute
  form.copyMode = DEFAULT_HOME_WAO_TIME.copyMode
  form.customCopy = DEFAULT_HOME_WAO_TIME.customCopy
  error.value = ''
}

async function submit() {
  if (saving.value || invalidRange.value) return
  saving.value = true
  error.value = ''
  try {
    await preferences.setHomeWaoTime({
      enabled: form.enabled,
      globalCyber: form.globalCyber,
      startMinute: form.startMinute,
      endMinute: form.endMinute,
      copyMode: form.copyMode,
      customCopy: normalizeHomeCustomCopy(form.customCopy),
    })
    emit('close')
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '保存失败，请重试'
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <SettingsDialogShell
    v-if="open"
    title="娃与娃Time"
    icon="ri-sparkling-2-line"
    width="450px"
    height="auto"
    description="定时切入夜间仪式氛围，并配置首页展示寄语。"
    :close-disabled="saving"
    @close="!saving && emit('close')"
  >
    <div class="wao-time-settings-body">
      <label class="wao-time-switch-row">
        <span class="wao-time-switch-copy">
          <strong>每日定时自动开启</strong>
          <small>
            {{
              form.enabled
                ? `将在每日 ${rangeSummary}${crossMidnight ? '（跨午夜）' : ''} 自动展示`
                : '已关闭定时切换，保留日常白昼首页'
            }}
          </small>
        </span>
        <input
          v-model="form.enabled"
          class="wao-time-checkbox"
          type="checkbox"
          :disabled="saving"
        />
      </label>

      <label class="wao-time-switch-row" :class="{ disabled: !form.enabled }">
        <span class="wao-time-switch-copy">
          <strong>全站启用夜幕赛博风格</strong>
          <small>
            {{
              form.globalCyber
                ? '时段内同步覆盖主窗口、独立聊天窗与 Mac 原生标题栏'
                : '关闭后仅首页展示深空舞台，聊天与其他页面保持常规主题'
            }}
          </small>
        </span>
        <input
          v-model="form.globalCyber"
          class="wao-time-checkbox"
          type="checkbox"
          :disabled="saving || !form.enabled"
        />
      </label>

      <div class="wao-time-range-grid" :class="{ disabled: !form.enabled }">
        <div class="wao-time-field">
          <label :for="startSelectId">开始时间</label>
          <select
            :id="startSelectId"
            v-model.number="form.startMinute"
            :disabled="saving || !form.enabled"
          >
            <option v-for="item in WAO_TIME_START_OPTIONS" :key="item.value" :value="item.value">
              {{ item.label }}
            </option>
          </select>
        </div>
        <div class="wao-time-field">
          <label :for="endSelectId">结束时间</label>
          <select
            :id="endSelectId"
            v-model.number="form.endMinute"
            :disabled="saving || !form.enabled"
          >
            <option v-for="item in WAO_TIME_END_OPTIONS" :key="item.value" :value="item.value">
              {{ item.label }}
            </option>
          </select>
        </div>
      </div>

      <p v-if="invalidRange" class="wao-time-warning" role="alert">开始与结束时间不能相同</p>

      <div class="wao-time-copy-section">
        <div class="wao-time-copy-header">
          <span>首页寄语</span>
          <div class="wao-time-copy-modes" role="radiogroup" aria-label="首页寄语方式">
            <button
              type="button"
              role="radio"
              class="wao-time-mode-btn"
              :class="{ active: form.copyMode === 'random' }"
              :aria-checked="form.copyMode === 'random'"
              :disabled="saving"
              @click="form.copyMode = 'random'"
            >
              随机激励语录
            </button>
            <button
              type="button"
              role="radio"
              class="wao-time-mode-btn"
              :class="{ active: form.copyMode === 'custom' }"
              :aria-checked="form.copyMode === 'custom'"
              :disabled="saving"
              @click="form.copyMode = 'custom'"
            >
              自定义文字
            </button>
          </div>
        </div>

        <div v-if="form.copyMode === 'custom'" class="wao-time-custom-field">
          <label class="wao-time-sr-only" :for="customCopyId">自定义首页寄语</label>
          <input
            :id="customCopyId"
            v-model="form.customCopy"
            type="text"
            :maxlength="MAX_HOME_CUSTOM_COPY_LENGTH"
            :disabled="saving"
            placeholder="写一句想在首页看到的话，留空将展示随机语录"
            @keydown.enter.prevent
          />
          <small class="wao-time-copy-count wao-tabular">
            {{ customCopyCount }} / {{ MAX_HOME_CUSTOM_COPY_LENGTH }}
          </small>
        </div>
        <p v-else class="wao-time-copy-hint">
          每日自动轮换一句温和的专注或激励短句，首页悬停寄语也可随时换一句。
        </p>
      </div>

      <div class="wao-time-preview-row">
        <WaoButton
          variant="secondary"
          :disabled="saving"
          @click="emit('toggle-preview')"
        >
          {{ previewing ? '退出预览' : '预览效果' }}
        </WaoButton>
        <button
          type="button"
          class="wao-time-reset-link"
          :disabled="saving"
          @click="resetDefault"
        >
          恢复默认（18:00 – 24:00）
        </button>
      </div>

      <p v-if="error" class="wao-time-error" role="alert">{{ error }}</p>
    </div>

    <template #footer>
      <div class="wao-time-actions">
        <WaoButton :disabled="saving" @click="emit('close')">取消</WaoButton>
        <WaoButton
          variant="primary"
          :loading="saving"
          :disabled="invalidRange"
          @click="submit"
        >
          保存
        </WaoButton>
      </div>
    </template>
  </SettingsDialogShell>
</template>

<style scoped>
.wao-time-settings-body {
  padding: var(--wao-space-2) var(--wao-space-3) var(--wao-space-3);
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-2);
}
.wao-time-switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-2);
  padding: var(--wao-space-2);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  cursor: pointer;
}
.wao-time-switch-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.wao-time-switch-copy strong {
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
}
.wao-time-switch-copy small {
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
}
.wao-time-checkbox {
  width: 18px;
  height: 18px;
  margin: 0;
  flex-shrink: 0;
  accent-color: var(--wao-primary);
  cursor: pointer;
}
.wao-time-range-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--wao-space-2);
}
.wao-time-switch-row.disabled {
  opacity: 0.58;
}
.wao-time-range-grid.disabled {
  opacity: 0.58;
}
.wao-time-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.wao-time-field label {
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text-2);
}
.wao-time-field select,
.wao-time-custom-field input {
  width: 100%;
  height: var(--wao-control-height);
  padding: 0 var(--wao-space-1);
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font-size: var(--wao-font-body);
}
.wao-time-field select:focus-visible,
.wao-time-custom-field input:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
}
.wao-time-copy-section {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-1);
  padding: var(--wao-space-2);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
}
.wao-time-copy-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--wao-space-1);
}
.wao-time-copy-header > span {
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text-2);
}
.wao-time-copy-modes {
  display: inline-flex;
  gap: 4px;
}
.wao-time-mode-btn {
  min-height: 28px;
  padding: 2px 10px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  cursor: pointer;
}
.wao-time-mode-btn.active {
  border-color: var(--wao-primary);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-weight: var(--wao-weight-heading);
}
.wao-time-mode-btn:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
}
.wao-time-custom-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.wao-time-copy-count {
  align-self: flex-end;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.wao-time-copy-hint {
  margin: 0;
  font-size: var(--wao-font-help);
  line-height: 1.5;
  color: var(--wao-text-3);
}
.wao-time-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
}
.wao-time-preview-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--wao-space-1);
}
.wao-time-reset-link {
  border: 0;
  background: transparent;
  padding: 4px 6px;
  border-radius: var(--wao-radius-control);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-help);
  cursor: pointer;
}
.wao-time-reset-link:hover:not(:disabled) {
  background: var(--wao-primary-soft);
}
.wao-time-warning,
.wao-time-error {
  margin: 0;
  padding: var(--wao-space-1) var(--wao-space-2);
  border: 1px solid var(--wao-danger-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-help);
}
.wao-time-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: var(--wao-space-1);
}
@media (max-width: 650px) {
  .wao-time-settings-body {
    padding: var(--wao-space-2);
  }
  .wao-time-range-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
