<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoField from '@/components/ui/WaoField.vue'
import { atMinute, overlaps, type BusySlot } from '@/utils/agenda'
import type { AgendaItem, Mutation } from '@/api/agenda'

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
    :title="original.revision ? '编辑日程' : '新建日程'"
    icon="ri-calendar-line"
    width="540px"
    height="auto"
    appearance="compact"
    :close-disabled="saving"
    @close="emit('close')"
  >
    <form class="agenda-editor" @submit.prevent="submit()" @input="confirmDelete = false">
      <p v-if="restored && !conflict">
        已恢复未保存草稿 <WaoButton variant="ghost" @click="reset">放弃草稿</WaoButton>
      </p>
      <fieldset :disabled="saving">
        <WaoField v-slot="{ id }" label="标题" required>
          <input
            :id="id"
            v-model="entry.title"
            data-autofocus
            autofocus
            required
            maxlength="200"
            placeholder="安排一段时间做什么？"
          />
        </WaoField>
        <label
          ><input type="checkbox" :checked="entry.allDay" @change="toggleAllDay" />
          全天　·　北京时间</label
        >
        <div class="pair">
          <WaoField v-slot="{ id }" label="开始">
            <input
              v-if="entry.allDay"
              :id="id"
              type="date"
              :value="entry.start.slice(0, 10)"
              @change="allDayInput('start', $event)"
            />
            <input v-else :id="id" v-model="entry.start" required type="datetime-local" />
          </WaoField>
          <WaoField v-slot="{ id }" label="结束">
            <input
              v-if="entry.allDay"
              :id="id"
              type="date"
              :value="atMinute(entry.end.slice(0, 10), -1).slice(0, 10)"
              @change="allDayInput('end', $event)"
            />
            <input v-else :id="id" v-model="entry.end" required type="datetime-local" />
          </WaoField>
        </div>
        <p v-if="warnings.length">
          与 {{ warnings.map((s) => s.title).join('、') }} 重叠，可调整时间或继续保存。
        </p>
        <p v-if="incomplete(entry.start, entry.end)">当前范围忙闲信息不完整。</p>
        <WaoField v-if="series" v-slot="{ id }" label="应用范围">
          <select :id="id" v-model="change.future">
            <option :value="false">仅本次</option>
            <option :value="true">本次及以后（替换后续例外）</option>
          </select>
        </WaoField>
        <div class="pair">
          <WaoField v-slot="{ id }" label="重复">
            <select :id="id" v-model="entry.repeat" :disabled="!canRepeat">
              <option value="NONE">不重复</option>
              <option value="DAILY">每天</option>
              <option value="WORKDAY">每个工作日（含调休）</option>
              <option value="WEEKLY">每周</option>
            </select>
          </WaoField>
          <WaoField v-slot="{ id }" label="站内提醒">
            <select :id="id" v-model="entry.remind">
              <option :value="null">不提醒</option>
              <option :value="0">开始时</option>
              <option v-for="n in [5, 10, 15, 30, 60, 1440]" :key="n" :value="n">
                提前 {{ n === 1440 ? '1 天' : n + ' 分钟' }}
              </option>
            </select>
          </WaoField>
        </div>
        <WaoField
          v-if="entry.repeat !== 'NONE' && canRepeat"
          v-slot="{ id }"
          label="重复至（可选）"
        >
          <input :id="id" v-model="entry.until" type="date" :min="entry.start.slice(0, 10)" />
        </WaoField>
        <details :open="!!original.entry.location || !!original.entry.notes">
          <summary>地点和备注</summary>
          <WaoField v-slot="{ id }" label="地点"
            ><input :id="id" v-model="entry.location" maxlength="300"
          /></WaoField>
          <WaoField v-slot="{ id }" label="备注">
            <textarea :id="id" v-model="entry.notes" rows="3" maxlength="5000" />
          </WaoField>
        </details>
      </fieldset>
      <p v-if="error || draftError || conflict" role="alert">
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
  padding: var(--wao-space-4);
  overflow: auto;
  font-size: var(--wao-font-body);
}
fieldset {
  padding: 0;
  margin: 0;
  border: 0;
  display: grid;
  gap: var(--wao-space-3);
  min-width: 0;
}
.pair {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(190px, 100%), 1fr));
  gap: var(--wao-space-2);
}
summary {
  color: var(--wao-text-3);
  cursor: pointer;
}
p {
  color: var(--wao-warning-strong);
  margin: var(--wao-space-1) 0;
  overflow-wrap: anywhere;
}
footer {
  position: sticky;
  bottom: 0;
  background: var(--wao-bg-card);
  padding-block: var(--wao-space-1);
  display: flex;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: var(--wao-space-2);
  margin-top: var(--wao-space-4);
}
footer > :first-child {
  margin-right: auto;
}
</style>
