<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { labelFeedback } from '@/composables/taskChangeFeedback'
import { useInputComposition } from '@/composables/inputComposition'
import { useTaskLabelsStore } from '@/stores/taskLabels'
import { labelProblem, splitTaskTags } from '@/utils/taskLabelText'
import CellMenu from './CellMenu.vue'
import TaskLabelChip from './TaskLabelChip.vue'
import TaskLabelChoices from './TaskLabelChoices.vue'

const props = defineProps<{ taskId: string; subId?: string; autoOpen?: boolean; inline?: boolean; compact?: boolean }>()
const emit = defineEmits<{ done: [] }>()
const labels = useTaskLabelsStore()
const composition = useInputComposition()
const editing = ref(false), query = ref(''), saving = ref(false), error = ref('')
const input = ref<HTMLInputElement>()
const trigger = ref<HTMLButtonElement | null>(null)
const choices = ref<InstanceType<typeof TaskLabelChoices>>()
const current = computed(() => labels.get(props.taskId, props.subId))
const key = computed(() => 'wao-task-label-draft:' + labels.identity + ':' + props.taskId + ':' + (props.subId ?? ''))
type Change = { base: string[]; tags: string[]; revision: number }
const pending = ref<Change>()
const selected = computed(() => pending.value?.tags ?? current.value.tags)
const conflict = ref(false)
const blocked = computed(() => !labels.ready || !!labels.error || (!!pending.value && !saving.value))
const search = computed(() => query.value.replace(/^[#＃]/, '').trim())
const draftTags = computed(() => splitTaskTags(search.value))

function focusInput() { input.value?.focus({ preventScroll: true }) }
function begin() {
  editing.value = true
  if (props.autoOpen) void nextTick(focusInput)
}
watch(key, () => {
  editing.value = false
  error.value = ''
  query.value = ''
  pending.value = undefined
  conflict.value = false
  saving.value = false
  composition.end()
  try {
    const saved = JSON.parse(localStorage.getItem(key.value) || 'null')
    if (saved) {
      query.value = saved.text
      pending.value = saved.change
      if (pending.value) error.value = '标签未保存，草稿已保留，请重试'
      begin()
    }
  } catch { error.value = '标签草稿读取失败，请保持页面并重试' }
  if (!labels.ready && !labels.loading) void labels.load()
}, { immediate: true })
watch(() => props.autoOpen && labels.ready, ready => { if (ready && !editing.value) begin() }, { immediate: true })

function protect() {
  try {
    if (!query.value && !pending.value) localStorage.removeItem(key.value)
    else localStorage.setItem(key.value, JSON.stringify({
      text: query.value, revision: pending.value?.revision ?? current.value.revision, change: pending.value,
    }))
    return true
  } catch { error.value = '无法保护本机草稿，请保持页面直到保存成功'; return false }
}
function dismiss() {
  if (saving.value || !protect()) return
  editing.value = false
}
function cancel() {
  if (saving.value) return
  query.value = ''
  pending.value = undefined
  error.value = ''
  conflict.value = false
  if (!protect()) return
  editing.value = false
  trigger.value?.focus()
  emit('done')
}

// 连续点击先更新选中状态。上一笔返回后用新版本提交剩余改动。
async function save() {
  if (saving.value || !pending.value || conflict.value || !labels.ready || labels.error) return
  const identity = key.value
  saving.value = true
  error.value = ''
  try {
    while (pending.value && identity === key.value) {
      const { revision, tags }: Change = pending.value
      error.value = labelProblem(tags)
      if (error.value) return
      if (current.value.revision !== revision) {
        conflict.value = true
        error.value = '标签已在其他位置修改，请重新读取后确认'
        return
      }
      const before = { ...current.value, tags: [...current.value.tags] }
      const after = await labels.save({ ...before, tags: [...tags] })
      if (identity !== key.value) return
      labelFeedback(before, after)
      if (pending.value.tags === tags) {
        pending.value = undefined
        query.value = ''
      } else {
        pending.value = { base: after.tags, revision: after.revision, tags: pending.value.tags }
      }
      protect()
    }
  } catch (cause) {
    if (identity !== key.value) return
    const failure = cause as { status?: number; response?: { status?: number } }
    conflict.value = (failure?.status ?? failure?.response?.status) === 409
    error.value = conflict.value ? '标签已在其他位置修改，请重新读取后确认' : '标签未保存，草稿已保留，请重试'
  } finally { if (identity === key.value) saving.value = false }
}
function change(tags: string[]) {
  if (blocked.value) return false
  error.value = labelProblem(tags)
  if (error.value) return false
  pending.value = { base: pending.value?.base ?? current.value.tags, revision: pending.value?.revision ?? current.value.revision, tags }
  protect()
  void save()
  return true
}
function add(tag: string) {
  return selected.value.includes(tag) || change([...selected.value, tag])
}
defineExpose({ add, selected })
function toggle(tag: string) {
  if (selected.value.includes(tag)) change(selected.value.filter(t => t !== tag))
  else add(tag)
}
function submit() {
  if (composition.active() || blocked.value || saving.value || !draftTags.value.length) return
  change([...new Set([...selected.value, ...draftTags.value])])
}
async function reload() {
  const identity = key.value
  await labels.load()
  if (identity !== key.value || labels.error) return
  conflict.value = false
  error.value = ''
  if (pending.value) {
    const { base, tags } = pending.value
    const merged = [...new Set([...current.value.tags.filter(t => !base.includes(t) || tags.includes(t)), ...tags.filter(t => !base.includes(t))])]
    pending.value = { base: current.value.tags, revision: current.value.revision, tags: merged }
    error.value = '已读取最新标签，请确认后重试'
    protect()
  }
}
</script>

<template>
  <div class="task-labels" :class="{ inline, compact }">
    <div v-if="selected.length && !autoOpen" class="label-chips" aria-label="当前标签">
      <TaskLabelChip v-for="tag in selected" :key="tag" :tag="tag" removable :disabled="blocked" @remove="toggle(tag)" />
    </div>
    <button v-if="!autoOpen" ref="trigger" class="label-trigger" type="button" :disabled="!labels.ready"
      aria-label="编辑任务标签" title="添加标签" aria-haspopup="dialog" :aria-expanded="editing" @click="editing ? dismiss() : begin()">
      <i :class="compact ? 'ri-add-line' : 'ri-price-tag-3-line'" aria-hidden="true" /><template v-if="!compact"> 标签</template>
    </button>
    <component :is="autoOpen ? 'div' : CellMenu" v-if="editing" v-bind="autoOpen ? {} : { anchor: trigger, minWidth: 300, customContent: true }"
      class="label-popover" @close="dismiss" @ready="focusInput">
      <form role="dialog" aria-label="编辑任务标签" @submit.prevent="submit" @keydown.esc.stop.prevent="autoOpen ? cancel() : dismiss()">
        <input ref="input" v-model="query" aria-label="搜索或新建标签" placeholder="搜索或新建标签，回车添加" maxlength="820"
          :readonly="saving || !!pending" @input="protect()" @compositionstart="composition.start" @compositionend="composition.end"
          @keydown="!composition.guard($event) && !composition.active($event) && choices?.keydown($event)" />
        <TaskLabelChoices ref="choices" :catalog="labels.catalog" :selected="selected" :query="search" :disabled="blocked" @choose="toggle" />
        <div v-if="error || labels.error" class="label-error" role="alert">
          {{ labels.error || error }}
          <button v-if="labels.error || conflict" type="button" @click="reload">重新读取</button>
          <button v-else-if="pending" type="button" :disabled="saving" @click="save">重试</button>
        </div>
        <button v-if="(query || pending) && !saving" class="cancel" type="button" @click="cancel">取消</button>
      </form>
    </component>
    <div v-if="!editing && (error || labels.error)" class="label-error" role="alert">
      {{ labels.error || error }}
      <button v-if="labels.error || conflict" type="button" @click="reload">重新读取</button>
      <button v-else-if="pending" type="button" :disabled="saving" @click="save">重试</button>
    </div>
  </div>
</template>

<style scoped>
.task-labels { position:relative; display:flex; min-width:0; align-items:center; flex-wrap:wrap; gap:6px; margin-block:4px; font:400 var(--wao-font-body)/1.5 var(--wao-font); }
.label-chips { display:contents; }
.label-chips > .label-chip { max-width:min(160px, 100%); }
button { border:0; background:transparent; color:var(--wao-primary-text); font:inherit; cursor:pointer; min-height:28px; }
button:disabled { opacity:.5; cursor:default; }
.label-trigger { flex-shrink:0; }
.compact .label-trigger { display:inline-flex; align-items:center; justify-content:center; min-width:24px; min-height:20px; padding:0; border:1px solid var(--wao-primary-line); border-radius:var(--wao-radius-pill); }
.label-popover { box-sizing:border-box; width:300px; max-width:min(100%,calc(100vw - 16px)); }
form { width:min(292px,calc(100vw - 32px)); box-sizing:border-box; max-width:100%; display:flex; flex-direction:column; gap:var(--wao-space-1); min-width:0; padding:var(--wao-space-1); color:var(--wao-text); font:400 var(--wao-font-body)/1.5 var(--wao-font); }
input { width:100%; box-sizing:border-box; min-width:0; padding:6px 4px; border:0; border-bottom:1px solid var(--wao-line); background:var(--wao-bg-card); color:var(--wao-text); font:inherit; }
input:focus { outline:none; border-color:var(--wao-primary); }
.cancel { align-self:flex-end; color:var(--wao-text-3); }
.label-error { color:var(--wao-danger-strong); width:100%; }
button:focus-visible { outline:2px solid var(--wao-primary); outline-offset:2px; }
@media(pointer:coarse) { button,.compact .label-trigger { min-height:44px; min-width:44px; } }
</style>
