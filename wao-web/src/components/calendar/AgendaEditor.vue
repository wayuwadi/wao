<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoSelect from '@/components/ui/WaoSelect.vue'
import CalendarDatePicker from '@/components/calendar/CalendarDatePicker.vue'
import { atMinute, type BusySlot } from '@/utils/agenda'
import { calendarIso } from '@/utils/calendarRange'
import type { AgendaEntry, AgendaItem, Mutation } from '@/api/agenda'

const repeatOptions: { value: AgendaEntry['repeat']; label: string }[] = [
  { value: 'NONE', label: '不重复' },
  { value: 'DAILY', label: '每天重复' },
  { value: 'WORKDAY', label: '每个工作日' },
  { value: 'WEEKLY', label: '每周重复' },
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
const baseHalfHours = Array.from({ length: 48 }, (_, i) => {
  const h = String(Math.floor(i / 2)).padStart(2, '0')
  const m = i % 2 === 0 ? '00' : '30'
  return `${h}:${m}`
})

const props = defineProps<{
  item: AgendaItem
  identity: string
  slots: BusySlot[]
  incomplete: (start: string, end: string) => boolean
  saving: boolean
  save: (change: Mutation) => Promise<void>
}>()
const emit = defineEmits<{ close: []; reload: []; task: [start: string, end: string] }>()
const todayIso = calendarIso(new Date())
const titleInputRef = ref<HTMLInputElement | null>(null)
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
const repeatModel = computed({
  get: () => entry.value.repeat,
  set: (v: string) => {
    entry.value.repeat = v as AgendaEntry['repeat']
  },
})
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

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number)
  return (h || 0) * 60 + (m || 0)
}

const startDay = computed({
  get: () => entry.value.start.slice(0, 10),
  set: (value: string) => {
    if (!value) return
    if (entry.value.allDay) {
      const prevSpan = Math.max(
        1,
        Math.round(
          (Date.parse(entry.value.end.slice(0, 10) + 'T00:00:00Z') -
            Date.parse(entry.value.start.slice(0, 10) + 'T00:00:00Z')) /
            86400000,
        ),
      )
      entry.value.start = atMinute(value, 0)
      entry.value.end = atMinute(value, prevSpan * 1440)
      return
    }
    const sameDay = entry.value.start.slice(0, 10) === entry.value.end.slice(0, 10)
    const clock = startClock.value
    const prevStart = entry.value.start.slice(0, 16)
    const prevEnd = entry.value.end.slice(0, 16)
    const diffMs = Date.parse(prevEnd + ':00Z') - Date.parse(prevStart + ':00Z')
    const durationMin = Number.isFinite(diffMs) && diffMs > 0 ? Math.round(diffMs / 60000) : 60
    entry.value.start = `${value}T${clock}`
    if (sameDay || entry.value.end <= entry.value.start) {
      entry.value.end = atMinute(value, toMinutes(clock) + durationMin)
    }
  },
})
const endDay = computed({
  get: () =>
    entry.value.allDay ? atMinute(entry.value.end.slice(0, 10), -1).slice(0, 10) : entry.value.end.slice(0, 10),
  set: (value: string) => {
    if (!value) return
    if (entry.value.allDay) {
      entry.value.end = atMinute(value, 1440)
      return
    }
    entry.value.end = `${value}T${endClock.value}`
  },
})
const startClock = computed({
  get: () => entry.value.start.slice(11, 16) || '09:00',
  set: (nextClock: string) => {
    const prevStart = entry.value.start.slice(0, 16)
    const prevEnd = entry.value.end.slice(0, 16)
    const diffMs = Date.parse(prevEnd + ':00Z') - Date.parse(prevStart + ':00Z')
    const durationMin = Number.isFinite(diffMs) && diffMs > 0 ? Math.round(diffMs / 60000) : 60
    const nextStartMin = toMinutes(nextClock)
    entry.value.start = atMinute(startDay.value, nextStartMin)
    entry.value.end = atMinute(startDay.value, nextStartMin + durationMin)
  },
})
const endClock = computed({
  get: () => entry.value.end.slice(11, 16) || '10:00',
  set: (nextClock: string) => {
    entry.value.end = `${endDay.value}T${nextClock}`
  },
})
function formatDurationHint(diffMinutes: number): string {
  if (diffMinutes < 60) return `${diffMinutes} 分钟`
  const hours = diffMinutes / 60
  return Number.isInteger(hours) ? `${hours} 小时` : `${Number(hours.toFixed(1))} 小时`
}
const startClockOptions = computed(() => {
  const set = new Set(baseHalfHours)
  if (startClock.value) set.add(startClock.value)
  return [...set].sort().map((t) => ({ value: t, label: t, selectedLabel: t }))
})
function formatClock(totalMinutes: number): string {
  const m = ((totalMinutes % 1440) + 1440) % 1440
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
}
const endClockOptions = computed(() => {
  const sameDay = startDay.value === endDay.value
  const startMin = toMinutes(startClock.value)
  if (!sameDay) {
    const set = new Set(baseHalfHours)
    if (endClock.value) set.add(endClock.value)
    return [...set].sort().map((t) => ({ value: t, label: t, selectedLabel: t }))
  }
  const list: { value: string; label: string; selectedLabel: string }[] = []
  const seen = new Set<string>()
  for (let diff = 30; startMin + diff < 1440 && diff <= 480; diff += 30) {
    const t = formatClock(startMin + diff)
    seen.add(t)
    list.push({ value: t, label: `${t} (${formatDurationHint(diff)})`, selectedLabel: t })
  }
  if (endClock.value && !seen.has(endClock.value)) {
    const diff = toMinutes(endClock.value) - startMin
    const hint = diff > 0 ? ` (${formatDurationHint(diff)})` : ''
    list.push({ value: endClock.value, label: `${endClock.value}${hint}`, selectedLabel: endClock.value })
    list.sort((a, b) => a.value.localeCompare(b.value))
  }
  return list
})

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
async function submit(deleting = false) {
  if (props.saving || conflict.value) return
  const e = entry.value
  if (!deleting && (!e.title.trim() || !e.start || !e.end || e.end <= e.start)) {
    error.value = '请填写主题，结束时间应晚于开始时间'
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

function onEscape(event: KeyboardEvent) {
  if (event.key === 'Escape' && !props.saving) emit('close')
}
onMounted(() => {
  window.addEventListener('keydown', onEscape)
  void nextTick(() => titleInputRef.value?.focus())
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onEscape)
})
</script>

<template>
  <Teleport to="body">
    <div class="agenda-backdrop" @click.self="!saving && emit('close')">
      <div
        class="agenda-card"
        role="dialog"
        aria-modal="true"
        :aria-label="original.revision ? '编辑日程' : '创建日程'"
      >
        <form class="agenda-editor" @submit.prevent="submit()" @input="confirmDelete = false">
          <p v-if="restored && !conflict" class="draft-bar">
            <span>已恢复未保存草稿</span>
            <WaoButton variant="ghost" @click="reset">放弃草稿</WaoButton>
          </p>
          <fieldset :disabled="saving">
            <div class="title-row">
              <input
                ref="titleInputRef"
                v-model="entry.title"
                class="title-input"
                data-autofocus
                autofocus
                required
                maxlength="200"
                aria-label="日程主题"
                placeholder="添加主题"
              />
              <button
                type="button"
                class="card-close"
                :disabled="saving"
                aria-label="关闭"
                @click="emit('close')"
              >
                <i class="ri-close-line" aria-hidden="true" />
              </button>
            </div>

            <div class="row-item">
              <i class="ri-time-line row-ico" aria-hidden="true" />
              <div class="row-body">
                <div class="feishu-time-line">
                  <CalendarDatePicker
                    v-model="startDay"
                    :today="todayIso"
                    aria-label="开始日期"
                  />
                  <WaoSelect
                    v-if="!entry.allDay"
                    v-model="startClock"
                    class="time-select"
                    size="compact"
                    menu-width="112px"
                    aria-label="开始时间"
                    :options="startClockOptions"
                  />
                  <span class="time-sep">—</span>
                  <WaoSelect
                    v-if="!entry.allDay"
                    v-model="endClock"
                    class="time-select"
                    size="compact"
                    menu-width="176px"
                    aria-label="结束时间"
                    :options="endClockOptions"
                  />
                  <CalendarDatePicker
                    v-model="endDay"
                    :today="todayIso"
                    :min="startDay"
                    aria-label="结束日期"
                  />
                </div>
              </div>
            </div>

            <div v-if="series" class="row-item">
              <i class="ri-git-branch-line row-ico" aria-hidden="true" />
              <div class="row-body">
                <WaoSelect
                  v-model="scopeModel"
                  class="inline-select"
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
                <div class="repeat-remind-row">
                  <WaoSelect
                    v-model="repeatModel"
                    class="inline-select"
                    size="compact"
                    aria-label="重复规则"
                    :disabled="!canRepeat"
                    :options="repeatOptions"
                  />
                  <span class="row-sub-ico"><i class="ri-notification-3-line" aria-hidden="true" /></span>
                  <WaoSelect
                    v-model="remindModel"
                    class="inline-select"
                    size="compact"
                    aria-label="提醒时间"
                    :options="remindOptions"
                  />
                </div>
                <div v-if="entry.repeat !== 'NONE' && canRepeat" class="until-row">
                  <span>重复至</span>
                  <CalendarDatePicker
                    :model-value="entry.until"
                    :today="todayIso"
                    :min="startDay"
                    placeholder="长期重复"
                    aria-label="重复截止日期"
                    @update:model-value="entry.until = $event"
                  />
                  <button
                    v-if="entry.until"
                    type="button"
                    class="until-clear"
                    @click="entry.until = null"
                  >
                    清除
                  </button>
                </div>
              </div>
            </div>

            <div class="row-item align-top">
              <i class="ri-align-left row-ico" aria-hidden="true" />
              <div class="row-body">
                <textarea
                  v-model="entry.notes"
                  class="plain-textarea"
                  rows="6"
                  maxlength="5000"
                  aria-label="描述"
                  placeholder="添加描述"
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
      </div>
    </div>
  </Teleport>
</template>
<style scoped>
.agenda-backdrop {
  position: fixed;
  inset: 0;
  z-index: 160;
  display: grid;
  place-items: center;
  padding: 20px;
  background: color-mix(in srgb, var(--wao-text) 10%, transparent);
}
.agenda-card {
  width: min(500px, calc(100vw - 32px));
  max-height: calc(100vh - 48px);
  display: flex;
  flex-direction: column;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
  box-shadow: var(--wao-shadow-modal);
  overflow: hidden;
  animation: waoPop 0.14s ease;
}
.agenda-editor {
  padding: 18px 20px 16px;
  overflow: auto;
  font-size: var(--wao-font-body);
}
fieldset {
  padding: 0;
  margin: 0;
  border: 0;
  display: grid;
  gap: 14px;
  min-width: 0;
}
.draft-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: 0 0 10px;
  padding: 6px 10px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
  font-size: var(--wao-font-caption);
}
.title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-bottom: 6px;
}
.title-input {
  flex: 1;
  min-width: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  padding: 2px 0;
  font-size: var(--wao-font-title);
  font-weight: 600;
  color: var(--wao-text);
  outline: none;
}
.title-input::placeholder {
  color: var(--wao-text-faint);
  font-weight: 500;
}
.card-close {
  flex: none;
  display: inline-grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-3);
  cursor: pointer;
}
.card-close:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.row-item {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.row-item.align-top {
  align-items: flex-start;
}
.row-ico {
  flex: none;
  width: 20px;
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
.feishu-time-line {
  display: flex;
  align-items: center;
  flex-wrap: nowrap;
  gap: 2px;
  margin-left: -8px;
}
.time-select :deep(.wao-select-trigger) {
  min-width: 58px;
  height: 30px;
  padding: 0 7px;
  border-color: transparent;
  background: transparent;
  font-size: var(--wao-font-body);
}
.time-select :deep(.wao-select-trigger:hover) {
  background: var(--wao-bg-hover);
}
.time-select :deep(.wao-select-trigger[aria-expanded='true']),
.time-select :deep(.wao-select-trigger:focus-visible) {
  border-color: var(--wao-primary);
  background: var(--wao-bg-card);
}
.time-select :deep(.wao-select-caret) {
  display: none;
}
.time-sep {
  color: var(--wao-text-3);
  padding: 0 2px;
}
.repeat-remind-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-left: -8px;
}
.inline-select :deep(.wao-select-trigger) {
  height: 30px;
  padding: 0 8px;
  border-color: transparent;
  background: transparent;
  font-size: var(--wao-font-body);
}
.inline-select :deep(.wao-select-trigger:hover) {
  background: var(--wao-bg-hover);
}
.inline-select :deep(.wao-select-trigger[aria-expanded='true']),
.inline-select :deep(.wao-select-trigger:focus-visible) {
  border-color: var(--wao-primary);
  background: var(--wao-bg-card);
}
.row-sub-ico {
  display: inline-flex;
  align-items: center;
  color: var(--wao-text-3);
  margin-left: 8px;
  font-size: var(--wao-font-section);
}
.until-row {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.until-clear {
  border: 0;
  background: transparent;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  cursor: pointer;
}
.until-clear:hover {
  color: var(--wao-text);
}
.plain-textarea {
  width: 100%;
  min-height: 150px;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: var(--wao-text);
  font: inherit;
  font-size: var(--wao-font-body);
  padding: 4px 0;
  line-height: 1.65;
  resize: vertical;
  outline: none;
}
.plain-textarea::placeholder {
  color: var(--wao-text-faint);
}
.err-line {
  margin: 10px 0 0;
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-help);
  overflow-wrap: anywhere;
}
footer {
  display: flex;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: var(--wao-space-1);
  margin-top: 16px;
}
footer > :first-child {
  margin-right: auto;
}
</style>
