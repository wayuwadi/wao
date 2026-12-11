<script setup lang="ts">
import { computed, reactive, ref, useId, watch } from 'vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import { usePreferenceStore } from '@/stores/preferences'
import {
  DEFAULT_HOME_WAO_TIME,
  WAO_TIME_END_OPTIONS,
  WAO_TIME_START_OPTIONS,
  formatWaoTimeRange,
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

const form = reactive<HomeWaoTimeSettings>({ ...preferences.homeWaoTime })
const saving = ref(false)
const error = ref('')

watch(
  () => props.open,
  (isOpen) => {
    if (!isOpen) return
    form.enabled = preferences.homeWaoTime.enabled
    form.startMinute = preferences.homeWaoTime.startMinute
    form.endMinute = preferences.homeWaoTime.endMinute
    error.value = ''
  },
  { immediate: true },
)

const invalidRange = computed(() => form.startMinute === form.endMinute)
const rangeSummary = computed(() => formatWaoTimeRange(form))
const crossMidnight = computed(() => form.startMinute > form.endMinute)

function resetDefault() {
  if (saving.value) return
  form.enabled = DEFAULT_HOME_WAO_TIME.enabled
  form.startMinute = DEFAULT_HOME_WAO_TIME.startMinute
  form.endMinute = DEFAULT_HOME_WAO_TIME.endMinute
  error.value = ''
}

async function submit() {
  if (saving.value || invalidRange.value) return
  saving.value = true
  error.value = ''
  try {
    await preferences.setHomeWaoTime({
      enabled: form.enabled,
      startMinute: form.startMinute,
      endMinute: form.endMinute,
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
    width="430px"
    height="auto"
    description="到达设定时段，首页自动切入深空光学仪式氛围。"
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
.wao-time-field select {
  width: 100%;
  height: var(--wao-control-height);
  padding: 0 var(--wao-space-1);
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font-size: var(--wao-font-body);
}
.wao-time-field select:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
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
