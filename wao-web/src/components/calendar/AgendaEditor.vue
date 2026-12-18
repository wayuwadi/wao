<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoSelect from '@/components/ui/WaoSelect.vue'
import { atMinute, overlaps, type BusySlot } from '@/utils/agenda'
import type { AgendaEntry, AgendaItem, Mutation } from '@/api/agenda'

const repeatChoices: { value: AgendaEntry['repeat']; label: string }[] = [
  { value: 'NONE', label: '不重复' },
  { value: 'DAILY', label: '每天' },
  { value: 'WORKDAY', label: '工作日' },
  { value: 'WEEKLY', label: '每周' },
]
const remindOptions = [
  { value: 'none', label: '不提醒' },
  { value: '0', label: '开始时提醒' },
  { value: '5', label: '提前 5 分钟' },
  { value: '10', label: '提前 10 分钟' },
  { value: '15', label: '提前 15 分钟' },
  { value: '30', label: '提前 30 分钟' },
  { value: '60', label: '提前 1 小时' },
  { value: '1440', label: '提前 1 天' },
]

const props = defineProps<{
  item: AgendaItem
  identity: string
  slots: BusySlot[]
  incomplete: (start: string, end: string) => boolean
  saving: boolean
  save: (change: Mutation) => Promise<void>
}>()
const emit = defineEmits<{ close: []; reload: []; task: [start: string, end: string] }>()
const original = props.item
const series = !!original.revision && original.entry.repeat !== 'NONE'
const key =
  'wao:agenda:' +
  props.identity +
  ':' +
  (original.revision
    ? original.id + ':' + original.part + ':' + original.occurrence
    : 'new:' + original.entry.start)
const error = ref(''),
  draftError = ref(''),
  confirmDelete = ref(false),
  conflict = ref(false)
const restored = ref(false)
const build = (): Mutation => ({
  ...original,
  entry: {
    ...original.entry,
    start: original.entry.start.slice(0, 16),
    end: original.entry.end.slice(0, 16),
  },
  future: false,
  changeId: crypto.randomUUID(),
  action: 'SAVE',
})
const change = ref(build())
try {
  const draft = JSON.parse(localStorage.getItem(key) || 'null') as Mutation | null
  if (draft?.entry && draft.changeId) {
    change.value = draft
    restored.value = true
    conflict.value = draft.revision !== original.revision
  }
} catch {
  draftError.value = '草稿读取失败'
}
// Keep the request id only for identical retries, including restored drafts.
watch(
  () => JSON.stringify([change.value.entry, change.value.future]),
  () => {
    change.value.changeId = crypto.randomUUID()
  },
  { flush: 'sync' },
)
const entry = computed(() => change.value.entry)
const remindModel = computed({
  get: () => (entry.value.remind == null ? 'none' : String(entry.value.remind)),
  set: (v: string) => {
    entry.value.remind = v === 'none' ? null : Number(v)
  },
})
const scopeModel = computed({
  get: () => (change.value.future ? 'future' : 'single'),
  set: (v: string) => {
    change.value.future = v === 'future'
  },
})
const canRepeat = computed(() => !series || change.value.future)
const warnings = computed(() =>
  entry.value.allDay
    ? []
    : overlaps(
        props.slots,
        entry.value.start,
        entry.value.end,
        original.id + ':' + original.part + ':' + original.occurrence,
      ),
)
function remember() {
  try {
    localStorage.setItem(key, JSON.stringify(change.value))
    draftError.value = ''
  } catch {
    draftError.value = '本机无法保存草稿，请勿关闭窗口'
  }
}
function removeDraft() {
  try {
    localStorage.removeItem(key)
  } catch {
    draftError.value = '草稿清理失败'
  }
}
watch(
  change,
  () => {
    if (!props.saving) remember()
  },
  { deep: true, flush: 'sync' },
)
function discard(reload = false) {
  removeDraft()
  if (reload) emit('reload')
  else emit('close')
}
function reset() {
  restored.value = false
  conflict.value = false
  error.value = ''
  change.value = build()
  removeDraft()
}
function toggleAllDay() {
  const e = entry.value,
    day = e.start.slice(0, 10)
  if (!day) return
  e.allDay = !e.allDay
  e.start = atMinute(day, e.allDay ? 0 : 540)
  e.end = atMinute(day, e.allDay ? 1440 : 600)
}
function allDayInput(field: 'start' | 'end', event: Event) {
  const value = (event.target as HTMLInputElement).value
  if (value) entry.value[field] = atMinute(value, field === 'start' ? 0 : 1440)
}
async function submit(deleting = false) {
  if (props.saving || conflict.value) return
  const e = entry.value
  if (!deleting && (!e.title.trim() || !e.start || !e.end || e.end <= e.start)) {
    error.value = '请填写标题，结束时间应晚于开始时间'
    return
  }
  if (deleting && !confirmDelete.value) {
    confirmDelete.value = true
    return
  }
  error.value = ''
  const action = deleting ? 'DELETE' : 'SAVE'
  if (change.value.action !== action) change.value.changeId = crypto.randomUUID()
  change.value.action = action
  remember()
  try {
    await props.save({
      ...change.value,
      entry: {
        ...e,
        title: e.title.trim(),
        until: e.repeat === 'NONE' || !canRepeat.value ? null : e.until || null,
      },
    })
    removeDraft()
  } catch (ex) {
    conflict.value = (ex as { status?: number }).status === 409
    error.value = ex instanceof Error ? ex.message : '保存失败，请重试'
  }
}
</script>

<template>
  <SettingsDialogShell
    :title="original.revision ? '编辑日程' : '创建日程'"
    icon="ri-calendar-event-line"
    width="500px"
    height="auto"
    appearance="compact"
    :close-disabled="saving"
    @close="emit('close')"
  >
    <form class="agenda-editor" @submit.prevent="submit()" @input="confirmDelete = false">
      <p v-if="restored && !conflict" class="draft-bar">
        <span>已恢复未保存草稿</span>
        <WaoButton variant="ghost" @click="reset">放弃草稿</WaoButton>
      </p>
      <fieldset :disabled="saving">
        <input
          v-model="entry.title"
          class="title-input"
          data-autofocus
          autofocus
          required
          maxlength="200"
          aria-label="日程主题"
          placeholder="添加主题"
        />

        <div class="row-item">
          <i class="ri-time-line row-ico" aria-hidden="true" />
          <div class="row-body">
            <div class="time-inputs">
              <input
                v-if="entry.allDay"
                type="date"
                aria-label="开始日期"
                :value="entry.start.slice(0, 10)"
                @change="allDayInput('start', $event)"
              />
              <input v-else v-model="entry.start" required type="datetime-local" aria-label="开始时间" />
              <span class="time-sep">—</span>
              <input
                v-if="entry.allDay"
                type="date"
                aria-label="结束日期"
                :value="atMinute(entry.end.slice(0, 10), -1).slice(0, 10)"
                @change="allDayInput('end', $event)"
              />
              <input v-else v-model="entry.end" required type="datetime-local" aria-label="结束时间" />
            </div>
            <label class="allday-toggle">
              <input type="checkbox" :checked="entry.allDay" @change="toggleAllDay" />
              <span>全天</span>
            </label>
          </div>
        </div>

        <p v-if="warnings.length" class="warn-line">
          <i class="ri-error-warning-line" aria-hidden="true" />
          与 {{ warnings.map((s) => s.title).join('、') }} 时间重叠
        </p>
        <p v-if="incomplete(entry.start, entry.end)" class="warn-line">当前范围忙闲信息不完整。</p>

        <div v-if="series" class="row-item">
          <i class="ri-git-branch-line row-ico" aria-hidden="true" />
          <div class="row-body">
            <WaoSelect
              v-model="scopeModel"
              size="compact"
              aria-label="应用范围"
              :options="[
                { value: 'single', label: '仅修改本次日程' },
                { value: 'future', label: '修改本次及以后所有重复' },
              ]"
            />
          </div>
        </div>

        <div class="row-item">
          <i class="ri-repeat-line row-ico" aria-hidden="true" />
          <div class="row-body">
            <div class="repeat-pills" role="group" aria-label="重复规则">
              <button
                v-for="opt in repeatChoices"
                :key="opt.value"
                type="button"
                class="repeat-pill"
                :class="{ on: entry.repeat === opt.value }"
                :disabled="!canRepeat"
                @click="entry.repeat = opt.value"
              >
                {{ opt.label }}
              </button>
            </div>
            <div v-if="entry.repeat !== 'NONE' && canRepeat" class="until-row">
              <span>重复至</span>
              <input v-model="entry.until" type="date" aria-label="重复截止日期" :min="entry.start.slice(0, 10)" />
              <span class="until-hint">留空长期重复</span>
            </div>
          </div>
        </div>

        <div class="row-item">
          <i class="ri-notification-3-line row-ico" aria-hidden="true" />
          <div class="row-body">
            <WaoSelect
              v-model="remindModel"
              size="compact"
              aria-label="提醒时间"
              :options="remindOptions"
            />
          </div>
        </div>

        <div class="row-item">
          <i class="ri-map-pin-line row-ico" aria-hidden="true" />
          <div class="row-body">
            <input
              v-model="entry.location"
              class="plain-input"
              maxlength="300"
              aria-label="地点"
              placeholder="添加地点（可选）"
            />
          </div>
        </div>

        <div class="row-item align-top">
          <i class="ri-align-left row-ico" aria-hidden="true" />
          <div class="row-body">
            <textarea
              v-model="entry.notes"
              class="plain-textarea"
              rows="2"
              maxlength="5000"
              aria-label="描述"
              placeholder="添加描述或今日计划要点（可选）"
            />
          </div>
        </div>
      </fieldset>
      <p v-if="error || draftError || conflict" class="err-line" role="alert">
        {{ error || draftError || '日程已有新版本，已保留原输入。' }}
        <WaoButton v-if="conflict" variant="ghost" @click="discard(true)"
          >放弃草稿并重新读取</WaoButton
        >
      </p>
      <footer>
        <WaoButton
          v-if="original.revision"
          variant="danger"
          :disabled="saving || conflict"
          @click="submit(true)"
          >{{ confirmDelete ? '确认删除' : '删除' }}</WaoButton
        >
        <WaoButton
          v-else
          variant="ghost"
          :disabled="saving"
          @click="emit('task', entry.start, entry.end)"
          >改建任务</WaoButton
        >
        <WaoButton variant="ghost" :disabled="saving" @click="discard()">取消</WaoButton>
        <WaoButton type="submit" variant="primary" :disabled="conflict" :loading="saving"
          >保存</WaoButton
        >
      </footer>
    </form>
  </SettingsDialogShell>
</template>
<style scoped>
.agenda-editor {
  padding: var(--wao-space-2) var(--wao-space-3) var(--wao-space-2);
  overflow: auto;
  font-size: var(--wao-font-body);
}
fieldset {
  padding: 0;
  margin: 0;
  border: 0;
  display: grid;
  gap: 12px;
  min-width: 0;
}
.draft-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: 0 0 8px;
  padding: 6px 10px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
  font-size: var(--wao-font-caption);
}
.title-input {
  width: 100%;
  border: 0;
  border-bottom: 1px solid var(--wao-divider);
  border-radius: 0;
  background: transparent;
  padding: 6px 2px 10px;
  font-size: var(--wao-font-title);
  font-weight: 600;
  color: var(--wao-text);
  outline: none;
}
.title-input:focus {
  border-bottom-color: var(--wao-primary);
}
.title-input::placeholder {
  color: var(--wao-text-faint);
  font-weight: 500;
}
.row-item {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}
.row-item.align-top {
  align-items: flex-start;
}
.row-ico {
  flex: none;
  width: 18px;
  text-align: center;
  color: var(--wao-text-3);
  font-size: var(--wao-font-section);
}
.row-item.align-top .row-ico {
  margin-top: 6px;
}
.row-body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.time-inputs {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.time-inputs input {
  flex: 1 1 156px;
  min-width: 0;
  height: 32px;
  padding: 0 8px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text);
  font: inherit;
  font-size: var(--wao-font-help);
}
.time-inputs input:focus {
  border-color: var(--wao-primary);
  outline: none;
  background: var(--wao-bg-card);
}
.time-sep {
  color: var(--wao-text-3);
}
.allday-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  width: fit-content;
  font-size: var(--wao-font-help);
  color: var(--wao-text-2);
  cursor: pointer;
}
.allday-toggle input {
  accent-color: var(--wao-primary);
}
.repeat-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.repeat-pill {
  height: 28px;
  padding: 0 11px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font: inherit;
  font-size: var(--wao-font-caption);
  cursor: pointer;
}
.repeat-pill:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.repeat-pill.on {
  border-color: var(--wao-primary);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-weight: 600;
}
.repeat-pill:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.until-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.until-row input {
  height: 28px;
  padding: 0 8px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text);
  font: inherit;
}
.until-hint {
  color: var(--wao-text-faint);
}
.plain-input,
.plain-textarea {
  width: 100%;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text);
  font: inherit;
  font-size: var(--wao-font-help);
  padding: 6px 10px;
  outline: none;
}
.plain-input:focus,
.plain-textarea:focus {
  border-color: var(--wao-primary);
  background: var(--wao-bg-card);
}
.plain-textarea {
  resize: vertical;
  line-height: 1.6;
}
.warn-line {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  padding: 6px 10px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
  font-size: var(--wao-font-caption);
}
.err-line {
  margin: 10px 0 0;
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-help);
  overflow-wrap: anywhere;
}
footer {
  position: sticky;
  bottom: 0;
  background: var(--wao-bg-card);
  padding-top: 12px;
  border-top: 1px solid var(--wao-divider);
  display: flex;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: var(--wao-space-1);
  margin-top: 14px;
}
footer > :first-child {
  margin-right: auto;
}
</style>
