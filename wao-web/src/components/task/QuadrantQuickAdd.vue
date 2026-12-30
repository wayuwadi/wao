<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useSessionStore } from '@/stores/session'
import { useDataStore } from '@/stores/data'
import WaoButton from '@/components/ui/WaoButton.vue'
import TaskHashLabels from './TaskHashLabels.vue'
import TaskCaptureFields from './TaskCaptureFields.vue'
import TodoQuickNlpChips from '@/components/todo/TodoQuickNlpChips.vue'
import { emptyCapture, capturePayload } from '@/utils/taskCapture'
import { parseTodoQuickNlp, type TodoQuickNlpDismissed } from '@/utils/todoQuickNlp'
import { useTaskLabelsStore } from '@/stores/taskLabels'
import type { Priority } from '@/types'
import { useInputComposition } from '@/composables/inputComposition'

const props = defineProps<{ priority: Priority; projectId: string; label: string; navigation?: boolean }>()
const emit = defineEmits<{ close: []; saved: []; 'saving-change': [saving: boolean] }>()
const session = useSessionStore(), data = useDataStore()
const labels=useTaskLabelsStore(), fields=ref(emptyCapture(props.projectId,props.priority))
const input = ref<HTMLInputElement>()
const expanded = ref(false)
const confirmed=ref(false)
function collapseOptions() {
  expanded.value = false
  input.value?.focus({ preventScroll: true })
}
const title = ref(''), id = ref(''), error = ref(''), saving = ref(false)
const nlpDismissed = ref<TodoQuickNlpDismissed>({})
const nlpPreview = computed(() => parseTodoQuickNlp(title.value, data.today, nlpDismissed.value))
watch(title, value => {
  if (nlpDismissed.value.dateRaw && !value.includes(nlpDismissed.value.dateRaw)) {
    nlpDismissed.value = { ...nlpDismissed.value, dateRaw: null }
  }
  if (nlpDismissed.value.priorityRaw && !value.toLowerCase().includes(nlpDismissed.value.priorityRaw.toLowerCase())) {
    nlpDismissed.value = { ...nlpDismissed.value, priorityRaw: null }
  }
})
function dismissNlpDate() {
  if (nlpPreview.value.date) nlpDismissed.value = { ...nlpDismissed.value, dateRaw: nlpPreview.value.date.raw }
}
function dismissNlpPriority() {
  if (nlpPreview.value.priority) nlpDismissed.value = { ...nlpDismissed.value, priorityRaw: nlpPreview.value.priority.raw }
}
const composition = useInputComposition()
watch(saving, value => emit('saving-change', value), { flush: 'sync' })
const projects = computed(() => props.navigation ? data.projects.filter(p => p.status !== '已完成') : undefined)
const selectableProjects = computed(() => projects.value ?? data.projects)
const isValidProject = (projectId: string) => !projectId || selectableProjects.value.some(p => p.id === projectId)
const defaultProjectId = () => (props.projectId && isValidProject(props.projectId)) ? props.projectId : ''
const targetProjectName = computed(() => {
  if (!fields.value.project) return '收集箱'
  return data.projectById(fields.value.project)?.name ?? ''
})
const placeholder = computed(() => {
  if (props.navigation) return '输入任务名称，回车添加'
  return targetProjectName.value ? `添加到「${targetProjectName.value}」，回车保存` : '添加任务，回车保存'
})
const storage = () => props.navigation ? sessionStorage : localStorage
const key = computed(() => props.navigation
  ? `wao-nav-task-draft:${session.account?.accountId}:${session.userId}`
  : `wao-quadrant-draft:${session.account?.accountId}:${session.userId}:${props.projectId}:${props.priority}`)
let generation = 0
onBeforeUnmount(() => { generation++ })
watch(key, () => {
  generation++
  expanded.value = false
  confirmed.value=false;title.value = ''; id.value = ''; error.value = ''; saving.value = false; nlpDismissed.value = {}
  composition.end()
  try {
    const draft = JSON.parse(storage().getItem(key.value) || '{}')
    title.value = draft.title || ''
    id.value = draft.id || ''
    confirmed.value = !!draft.saved
    const loaded = { ...emptyCapture(defaultProjectId(), props.priority), ...draft.fields }
    if (!confirmed.value && loaded.project && !isValidProject(loaded.project)) {
      loaded.project = defaultProjectId()
    }
    fields.value = loaded
  }
  catch { error.value = '无法读取草稿' }
}, { immediate: true, flush: 'sync' })
function protect() {
  id.value ||= crypto.randomUUID().replace(/-/g, '')
  try { storage().setItem(key.value, JSON.stringify({ title: title.value, id: id.value, fields:fields.value,saved:confirmed.value })) }
  catch { error.value = '无法保护草稿，请保存后再离开' }
}
watch(fields,protect,{deep:true})
async function submit() {
  if (!title.value.trim() || saving.value || composition.active()) return
  protect(); saving.value = true; error.value = ''
  const retryingLabels = confirmed.value
  const attempt = generation
  const active = () => attempt === generation && key.value === draftKey
  const draftKey = key.value, taskId = id.value
  const nlp = nlpPreview.value
  const taskTitle = nlp.cleanedTitle || title.value.trim()
  const form = input.value?.form, restoreInput = !!form?.contains(document.activeElement)
  try {
    if (!confirmed.value && fields.value.project && !isValidProject(fields.value.project)) {
      throw new Error('所选清单暂不可用，请重新选择或存入收集箱')
    }
    const effectiveFields = {
      ...fields.value,
      due: fields.value.due || nlp.date?.due || '',
      pr: nlp.priority?.priority ?? fields.value.pr,
    }
    const payload={...capturePayload(effectiveFields),title:taskTitle,desc:'',owner:session.userId}
    const existing = data.taskById(taskId)
    if (confirmed.value) { /* Retry only unsaved labels after acknowledged creation. */
    } else if (existing) {
      data.patchTask(taskId, payload)
      await data.flushTask(taskId)
      if (data.taskSaveState(taskId) !== 'saved') throw new Error('任务未保存，请重试')
    } else {
      const result = await data.addTask(payload, taskId)
      if (!result.persisted) throw new Error('任务未保存，请重试')
    }
    if(!active()) return
    confirmed.value=true;protect()
    const tags=[...new Set(fields.value.tags.split(/[,，]/).map(t=>t.trim()).filter(Boolean))]
    if(tags.length || retryingLabels){if(!labels.ready)await labels.load();if(!active())return;if(!labels.ready)throw new Error('任务已保存，标签读取失败');await labels.save({...labels.get(taskId),tags});if(!active())return}
    storage().removeItem(draftKey)
    if (active()) { title.value = ''; id.value = ''; confirmed.value=false; expanded.value = false; nlpDismissed.value = {}; emit('saved') }
  } catch (e) {
    if (active()) error.value = e instanceof Error ? e.message : '任务未保存，请重试'
  } finally {
    if (active()) {
      saving.value = false; await nextTick()
      if (active() && restoreInput && (document.activeElement === document.body || form?.contains(document.activeElement))) {
        const target = input.value?.disabled ? form?.querySelector<HTMLButtonElement>('button:not(:disabled)') : input.value
        target?.focus({ preventScroll: true })
      }
    }
  }
}
// 按下鼠标时先失焦，此时收起会令下方任务移位，导致本次点击落空。
function outsideClick(event: MouseEvent) {
  if (!title.value.trim() && !saving.value && !input.value?.form?.contains(event.target as Node)) emit('close')
}
function inputKey(event: KeyboardEvent) {
  if (composition.guard(event)) return
  if (event.key === 'Enter') { event.preventDefault(); void submit() }
}
function onEscape(event: KeyboardEvent) {
  if (props.navigation || saving.value || composition.active(event) || event.defaultPrevented) return
  event.preventDefault()
  event.stopPropagation()
  if (expanded.value) collapseOptions()
  else emit('close')
}
onMounted(() => {
  if (props.navigation) return
  input.value?.focus()
  document.addEventListener('click', outsideClick, true)
})
onBeforeUnmount(() => document.removeEventListener('click', outsideClick, true))
</script>

<template>
  <form class="quadrant-quick-add" :class="{ navigation, compact: !navigation }" :aria-label="`在${label}添加任务`" @submit.prevent="submit" @compositionstart="composition.start" @compositionend="composition.end" @keydown="composition.guard" @keydown.esc="onEscape">
    <div class="input-row">
      <i v-if="!navigation" class="ri-add-line add-mark" aria-hidden="true" />
      <input ref="input" v-model="title" :aria-label="`${label}任务名称`" :placeholder="placeholder" :disabled="saving || confirmed" @input="protect" @keydown="inputKey" />
      <WaoButton v-if="navigation" type="submit" variant="primary" :loading="saving" :disabled="!title.trim()">
        {{ saving ? '保存中…' : confirmed ? '重试标签' : error ? '重试' : '添加任务' }}
      </WaoButton>
      <template v-else>
        <button type="button" class="options" title="清单、日期、优先级与标签" aria-label="任务选项" :aria-expanded="expanded"
          :disabled="saving" @mousedown.prevent @click="expanded = !expanded">
          <i class="ri-equalizer-line" aria-hidden="true" />
        </button>
        <button type="submit" class="add" :disabled="saving || !title.trim()" :aria-label="saving ? '保存中' : confirmed ? '重试标签' : error ? '重试' : '添加任务'" title="回车添加">
          <i v-if="saving" class="ri-loader-4-line spin" aria-hidden="true" />
          <span v-else-if="error || confirmed">{{ confirmed ? '重试标签' : '重试' }}</span>
          <i v-else class="ri-corner-down-left-line" aria-hidden="true" />
        </button>
        <button type="button" aria-label="收起添加任务" title="收起（Esc）" :disabled="saving" @mousedown.prevent @click="emit('close')">
          <i class="ri-close-line" aria-hidden="true" />
        </button>
      </template>
    </div>
    <TodoQuickNlpChips
      v-if="!confirmed"
      :parsed="nlpPreview"
      :disabled="saving"
      :compact="!navigation"
      @dismiss-date="dismissNlpDate"
      @dismiss-priority="dismissNlpPriority"
    />
    <TaskHashLabels :anchor="input" v-model:tags="fields.tags" :disabled="saving || confirmed" />
    <TaskCaptureFields :compact="!navigation" :expanded="expanded" :projects="projects" v-model="fields" :title="nlpPreview.date ? '' : title" :saved="confirmed" :disabled="saving" @title="title=$event;protect()" />
    <p v-if="error" role="alert">{{ error }}</p>
  </form>
</template>

<style scoped>
.input-row { display: flex; align-items: center; gap: var(--wao-space-1); }
input { flex: 1; min-width: 0; width: 0; border: 0; background: transparent; color: var(--wao-text); font: inherit; padding: var(--wao-space-1); }
button:disabled { opacity: .5; cursor: default; }
.navigation input:focus-visible, button:focus-visible { outline: 2px solid var(--wao-primary); outline-offset: 1px; }
.quadrant-quick-add.compact {
  margin: 4px 0;
  padding: 3px 4px 3px 2px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-3);
}
.quadrant-quick-add.compact:focus-within { border-color: color-mix(in srgb, var(--quadrant-color, var(--wao-text)) 38%, var(--wao-line)); }
.compact .input-row { gap: 2px; }
.add-mark { width: 26px; text-align: center; color: var(--quadrant-color, var(--wao-text-3)); font-size: var(--wao-font-section); }
.compact input { padding: 4px; line-height: 22px; font-size: var(--wao-font-body); }
.compact input:focus-visible { outline: none; }
.compact .input-row button {
  display: inline-flex; align-items: center; justify-content: center; flex: none;
  min-width: 28px; min-height: 28px; padding: 0 4px;
  border: 0; border-radius: var(--wao-radius-control);
  background: transparent; color: var(--wao-text-3); font-size: var(--wao-font-section);
}
.compact button span { font-size: var(--wao-font-help); }
.compact .input-row button:enabled { cursor: pointer; }
.compact .input-row button:enabled:hover, .compact .options[aria-expanded="true"] { background: var(--wao-bg-hover); color: var(--wao-text); }
.compact .input-row .add:enabled { color: var(--wao-primary-text); background: var(--wao-primary-soft); }
.compact .input-row .add:enabled:hover { background: var(--wao-primary); color: var(--wao-on-primary); }
@media (pointer: coarse) {
  .compact .input-row button { min-width: 44px; min-height: 44px; }
}
@container (max-width: 300px) {
  .compact .input-row { flex-wrap: wrap; justify-content: flex-end; }
  .compact input { flex: 1 0 calc(100% - 30px); }
}
p { color: var(--wao-danger-strong); margin: var(--wao-space-1) 0 0; }
.navigation { margin: 0; padding: 0; border: 0; }
.navigation .input-row { flex-wrap: wrap; }
.navigation .input-row input {
  min-width: 150px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-page);
}
.navigation :deep(.capture-fields) { padding: var(--wao-space-1) 0 0; }
.navigation :deep(summary) { min-height: 0; }
.navigation :deep(.time-preview) { gap: 4px; margin-bottom: var(--wao-space-1); }
.navigation :deep(.time-preview span) { flex-basis: 100%; }
.navigation :deep(.time-preview .wao-button) { min-height: 28px; padding: 3px 10px; }
</style>
