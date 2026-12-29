<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoSelect from '@/components/ui/WaoSelect.vue'
import WaoSwitch from '@/components/ui/WaoSwitch.vue'
import { useDailyRitualsStore, type DailyRitualDraft } from '@/stores/dailyRituals'
import {
  DAILY_RITUALS_MAX_ITEMS,
  ritualTargetLabel,
  ritualTriggerLabel,
  type DailyRitualItem,
  type DailyRitualTarget,
  type DailyRitualTriggerMode,
} from '@/utils/dailyRituals'

const rituals = useDailyRitualsStore()

const editorOpen = ref(false)
const editingId = ref<string | null>(null)
const formError = ref('')

const form = reactive<DailyRitualDraft>({
  title: '',
  message: '',
  enabled: true,
  startTime: '09:00',
  endTime: '11:30',
  trigger: 'active',
  target: '/todo',
  workdaysOnly: true,
})

const triggerOptions: Array<{ value: DailyRitualTriggerMode; label: string }> = [
  { value: 'active-or-ready', label: '时段首次活跃或就位后' },
  { value: 'active', label: '时段首次活跃' },
  { value: 'ready', label: '就位打卡后' },
]

const targetOptions: Array<{ value: DailyRitualTarget; label: string }> = [
  { value: '/todo', label: '待办（今日视图）' },
  { value: '/notes', label: '小记' },
  { value: '/calendar', label: '日程' },
  { value: 'none', label: '仅提示（不跳转）' },
]

const countLabel = computed(() => `${rituals.config.items.length} / ${DAILY_RITUALS_MAX_ITEMS}`)

function openCreate() {
  if (!rituals.canAddMore) return
  editingId.value = null
  formError.value = ''
  form.title = ''
  form.message = ''
  form.enabled = true
  form.startTime = '09:00'
  form.endTime = '11:30'
  form.trigger = 'active'
  form.target = '/todo'
  form.workdaysOnly = true
  editorOpen.value = true
}

function openEdit(item: DailyRitualItem) {
  editingId.value = item.id
  formError.value = ''
  form.title = item.title
  form.message = item.message
  form.enabled = item.enabled
  form.startTime = item.startTime
  form.endTime = item.endTime
  form.trigger = item.trigger
  form.target = item.target
  form.workdaysOnly = item.workdaysOnly
  editorOpen.value = true
}

function cancelEdit() {
  editorOpen.value = false
  editingId.value = null
  formError.value = ''
}

function submitEdit() {
  formError.value = ''
  if (!form.title.trim()) {
    formError.value = '请填写节奏标题'
    return
  }
  const result = rituals.upsertRitual({
    id: editingId.value ?? undefined,
    title: form.title,
    message: form.message || form.title,
    enabled: form.enabled,
    startTime: form.startTime,
    endTime: form.endTime,
    trigger: form.trigger,
    target: form.target,
    workdaysOnly: form.workdaysOnly,
  })
  if (!result.ok) {
    formError.value = result.error ?? '保存失败，请检查输入'
    return
  }
  editorOpen.value = false
  editingId.value = null
}

function badgeText(item: DailyRitualItem): string {
  if (item.id === 'morning-todo') return '默认开启'
  if (item.preset) return '预置模板'
  return '自定义'
}

function describeMeta(item: DailyRitualItem): string {
  const parts = [
    `${item.startTime}–${item.endTime}`,
    ritualTriggerLabel(item.trigger),
    `跳转${ritualTargetLabel(item.target)}`,
  ]
  if (item.workdaysOnly) parts.push('仅工作日')
  return parts.join(' · ')
}
</script>

<template>
  <section
    class="daily-rituals-settings"
    aria-label="个人每日节奏设置"
    data-testid="daily-rituals-settings"
  >
    <header class="rituals-head">
      <div class="rituals-head-main">
        <div class="rituals-title-row">
          <i class="ri-sun-line" aria-hidden="true" />
          <h3>个人每日节奏</h3>
          <span class="rituals-quota" data-testid="rituals-quota">{{ countLabel }}</span>
        </div>
        <p class="rituals-subtitle">
          仅在电脑活跃或就位后温和轻提，手机端自动静默；当日主动完成或访问目标页面后自动消退。
        </p>
      </div>
      <div class="rituals-head-actions">
        <span v-if="rituals.saving" class="rituals-sync">保存中…</span>
        <span v-else-if="rituals.savedAt" class="rituals-sync is-saved">{{ rituals.savedAt }} 已同步</span>
        <WaoButton
          variant="secondary"
          size="small"
          :disabled="!rituals.canAddMore"
          data-testid="rituals-add-btn"
          @click="openCreate"
        >
          <i class="ri-add-line" aria-hidden="true" />添加自定义节奏
        </WaoButton>
      </div>
    </header>

    <p v-if="!rituals.canAddMore" class="rituals-limit-hint" data-testid="rituals-limit-hint">
      已达 {{ DAILY_RITUALS_MAX_ITEMS }} 条上限，保持节奏轻盈克制；可编辑或删除已有自定义节奏。
    </p>
    <p v-if="rituals.error" class="rituals-error" role="alert">
      {{ rituals.error }}
    </p>

    <div class="rituals-list" data-testid="rituals-list">
      <article
        v-for="item in rituals.config.items"
        :key="item.id"
        class="ritual-row"
        :class="{ 'is-disabled': !item.enabled }"
        :data-testid="`ritual-item-${item.id}`"
      >
        <div class="ritual-row-main">
          <div class="ritual-row-title">
            <strong class="ritual-name">{{ item.title }}</strong>
            <span class="ritual-badge" :class="{ 'is-custom': !item.preset }">{{ badgeText(item) }}</span>
          </div>
          <p class="ritual-copy">{{ item.message }}</p>
          <p class="ritual-meta">{{ describeMeta(item) }}</p>
        </div>

        <div class="ritual-row-controls">
          <button
            type="button"
            class="ritual-text-btn"
            :data-testid="`ritual-edit-${item.id}`"
            @click="openEdit(item)"
          >
            编辑
          </button>
          <button
            v-if="!item.preset"
            type="button"
            class="ritual-text-btn is-danger"
            :data-testid="`ritual-delete-${item.id}`"
            @click="rituals.deleteRitual(item.id)"
          >
            删除
          </button>
          <WaoSwitch
            :model-value="item.enabled"
            :aria-label="`开启${item.title}`"
            :data-testid="`ritual-switch-${item.id}`"
            @update:model-value="rituals.toggleRitual(item.id, $event)"
          />
        </div>
      </article>
    </div>

    <form
      v-if="editorOpen"
      class="ritual-editor"
      data-testid="ritual-editor-form"
      @submit.prevent="submitEdit"
    >
      <div class="ritual-editor-head">
        <h4>{{ editingId ? '编辑个人节奏' : '新增自定义节奏' }}</h4>
        <span class="ritual-editor-tz">上海时间（UTC+8）</span>
      </div>

      <div class="ritual-form-grid">
        <label class="ritual-field">
          <span class="ritual-field-label">节奏标题</span>
          <input
            v-model.trim="form.title"
            type="text"
            maxlength="40"
            placeholder="例如：午间沉淀 · 写三条小记"
            data-testid="ritual-input-title"
          />
        </label>

        <label class="ritual-field">
          <span class="ritual-field-label">温和提醒语</span>
          <input
            v-model.trim="form.message"
            type="text"
            maxlength="80"
            placeholder="例如：午后收一收思绪，随手记下今天的关键想法？"
            data-testid="ritual-input-message"
          />
        </label>

        <div class="ritual-field">
          <span class="ritual-field-label">生效时段</span>
          <div class="ritual-time-range">
            <input
              v-model="form.startTime"
              type="time"
              aria-label="开始时间"
              data-testid="ritual-input-start"
            />
            <span class="ritual-time-sep">至</span>
            <input
              v-model="form.endTime"
              type="time"
              aria-label="结束时间"
              data-testid="ritual-input-end"
            />
          </div>
        </div>

        <div class="ritual-field">
          <span class="ritual-field-label">触发方式</span>
          <WaoSelect
            v-model="form.trigger"
            size="compact"
            :block="true"
            aria-label="触发方式"
            :options="triggerOptions"
          />
        </div>

        <div class="ritual-field">
          <span class="ritual-field-label">点击后跳转</span>
          <WaoSelect
            v-model="form.target"
            size="compact"
            :block="true"
            aria-label="点击后跳转"
            :options="targetOptions"
          />
        </div>

        <label class="ritual-workday-row">
          <span class="ritual-workday-copy">
            <strong>仅工作日提醒</strong>
            <small>开启后仅在周一至周五触发，周末保持静默</small>
          </span>
          <WaoSwitch v-model="form.workdaysOnly" aria-label="仅工作日提醒" data-testid="ritual-input-workdays" />
        </label>
      </div>

      <p v-if="formError" class="rituals-error" role="alert">{{ formError }}</p>

      <div class="ritual-editor-footer">
        <WaoButton variant="ghost" size="small" type="button" @click="cancelEdit">取消</WaoButton>
        <WaoButton variant="primary" size="small" type="submit" data-testid="ritual-save-btn">
          保存节奏
        </WaoButton>
      </div>
    </form>
  </section>
</template>

<style scoped>
.daily-rituals-settings {
  margin-top: var(--wao-space-2);
  padding: 14px var(--wao-space-2);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.rituals-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--wao-space-2);
  flex-wrap: wrap;
}

.rituals-head-main {
  flex: 1 1 320px;
  min-width: 0;
}

.rituals-title-row {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
}

.rituals-title-row i {
  color: var(--wao-primary-text);
  font-size: var(--wao-font-section);
  flex: none;
}

.rituals-title-row h3 {
  margin: 0;
  font-size: var(--wao-font-card-title);
  font-weight: var(--wao-weight-heading);
  line-height: var(--wao-line-heading);
  color: var(--wao-text);
}

.rituals-quota {
  padding: 1px 8px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.rituals-subtitle {
  margin: 6px 0 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
  line-height: 1.6;
}

.rituals-head-actions {
  display: inline-flex;
  align-items: center;
  gap: var(--wao-space-1);
  flex: none;
}

.rituals-sync {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  white-space: nowrap;
}

.rituals-sync.is-saved {
  color: var(--wao-success);
}

.rituals-limit-hint {
  margin: 0;
  padding: 8px 12px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.rituals-error {
  margin: 0;
  padding: 8px 12px;
  border-radius: var(--wao-radius-control);
  border: 1px solid var(--wao-danger-line);
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-caption);
}

.rituals-list {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-1);
}

.ritual-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-2);
  padding: 10px 14px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  transition: border-color 0.14s ease, opacity 0.14s ease;
}

.ritual-row.is-disabled {
  opacity: 0.72;
}

.ritual-row-main {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ritual-row-title {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  flex-wrap: wrap;
}

.ritual-name {
  font-size: var(--wao-font-body);
  font-weight: 600;
  color: var(--wao-text);
}

.ritual-badge {
  padding: 1px 8px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  font-weight: 500;
  white-space: nowrap;
}

.ritual-badge.is-custom {
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line-control);
  color: var(--wao-text-2);
}

.ritual-copy {
  margin: 0;
  font-size: var(--wao-font-help);
  color: var(--wao-text-2);
  line-height: 1.5;
}

.ritual-meta {
  margin: 0;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  font-variant-numeric: tabular-nums;
}

.ritual-row-controls {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  flex: none;
}

.ritual-text-btn {
  border: 0;
  border-radius: var(--wao-radius-control);
  padding: 4px 8px;
  background: transparent;
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  white-space: nowrap;
  cursor: pointer;
}

.ritual-text-btn:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.ritual-text-btn.is-danger:hover {
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
}

.ritual-editor {
  padding: 12px 14px;
  border: 1px solid var(--wao-primary-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-primary-tint);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ritual-editor-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
}

.ritual-editor-head h4 {
  margin: 0;
  font-size: var(--wao-font-body);
  font-weight: 600;
  color: var(--wao-text);
}

.ritual-editor-tz {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  white-space: nowrap;
}

.ritual-form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px var(--wao-space-2);
}

.ritual-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.ritual-field-label {
  font-size: var(--wao-font-help);
  font-weight: 500;
  color: var(--wao-text-2);
  white-space: nowrap;
}

.ritual-field input[type='text'],
.ritual-time-range input[type='time'] {
  min-height: 36px;
  padding: 6px 10px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font-size: var(--wao-font-help);
  width: 100%;
  box-sizing: border-box;
}

.ritual-field input[type='text']:focus,
.ritual-time-range input[type='time']:focus {
  outline: none;
  border-color: var(--wao-primary);
  box-shadow: var(--wao-focus-ring);
}

.ritual-time-range {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
}

.ritual-time-sep {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  flex: none;
}

.ritual-workday-row {
  grid-column: 1 / -1;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-2);
  padding: 10px 12px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
}

.ritual-workday-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.ritual-workday-copy strong {
  font-size: var(--wao-font-help);
  font-weight: 600;
  color: var(--wao-text);
}

.ritual-workday-copy small {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}

.ritual-editor-footer {
  display: flex;
  justify-content: flex-end;
  gap: var(--wao-space-1);
}

@media (max-width: 680px) {
  .ritual-form-grid {
    grid-template-columns: 1fr;
  }
  .ritual-row {
    align-items: flex-start;
  }
}

@media (prefers-reduced-motion: reduce) {
  .ritual-row {
    transition: none;
  }
}
</style>
