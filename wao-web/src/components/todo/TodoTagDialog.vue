<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoField from '@/components/ui/WaoField.vue'
import { useInputComposition } from '@/composables/inputComposition'
import { taskLabelKey, useTaskLabelsStore } from '@/stores/taskLabels'
import type { Task } from '@/types'
import type { ProjectItemRefs } from '@/utils/projectWorkItems'

const props = defineProps<{
  mode: 'rename' | 'delete'
  source: string
  items: Task[]
  itemRefs: ProjectItemRefs
}>()
const emit = defineEmits<{ close: []; saved: [target: string | null, count: number] }>()
const labels = useTaskLabelsStore()
const owner = labels.identity
const rename = props.mode === 'rename'
const draftKey = 'wao-todo-tag-rename:' + owner + ':' + props.source
const input = ref<HTMLInputElement>()
const name = ref(props.source)
const composition = useInputComposition()
const busy = ref(false), error = ref(''), conflict = ref(false), draftError = ref(false)
const saved = ref(0)
const target = computed(() => rename ? name.value.trim() : null)
const merging = computed(() => !saved.value && !!target.value && target.value !== props.source && labels.catalog.includes(target.value))
const invalid = computed(() => rename && /[,，\u0000-\u001f\u007f-\u009f]/.test(name.value))
const eligible = computed(() => {
  const result = new Map<string, string>()
  for (const item of props.items) {
    const source = props.itemRefs[item.id]
    result.set(taskLabelKey(source?.taskId ?? item.id, source?.subId), item.title)
  }
  return result
})

// 只处理打开确认框时命中的个人待办，后续同步不能扩大操作范围。
const pending = ref(Object.entries(labels.rows).flatMap(([key, row]) =>
  eligible.value.has(key) && row.tags.includes(props.source) ? [{ key, ...row }] : []))
const total = pending.value.length
const disabled = computed(() => busy.value || !total || !labels.ready || !!labels.error || invalid.value ||
  (rename && (!target.value || target.value === props.source || target.value.length > 40)))
let active = true
watch(() => labels.identity, () => { active = false; emit('close') }, { flush: 'sync' })
onBeforeUnmount(() => { active = false })
onMounted(async () => {
  if (!rename) return
  try { name.value = sessionStorage.getItem(draftKey) ?? props.source }
  catch { draftError.value = true }
  await nextTick()
  input.value?.focus({ preventScroll: true })
  input.value?.select()
})
function draft(clear = false) {
  if (!rename) return
  try {
    if (clear) sessionStorage.removeItem(draftKey)
    else sessionStorage.setItem(draftKey, name.value)
    draftError.value = false
  } catch { draftError.value = true }
}
function cancel() {
  if (busy.value) return
  draft(true)
  emit('close')
}
async function reload() {
  if (busy.value) return
  busy.value = true
  await labels.load()
  if (!active) return
  busy.value = false
  if (labels.error) return
  pending.value = pending.value.flatMap(({ key }) => {
    const row = labels.rows[key]
    return eligible.value.has(key) && row?.tags.includes(props.source) ? [{ key, ...row }] : []
  })
  conflict.value = false
  error.value = ''
  if (!pending.value.length) {
    draft(true)
    emit('saved', target.value, saved.value)
  }
}
async function apply() {
  if (disabled.value || conflict.value || composition.active() || !active) return
  const next = target.value
  busy.value = true
  error.value = ''
  draft()
  try {
    while (pending.value.length && active) {
      const { key, taskId, subId, tags, revision } = pending.value[0]!
      if (!eligible.value.has(key) || labels.rows[key]?.revision !== revision) {
        conflict.value = true
        error.value = '任务归属或标签已改变，请重新读取后确认。'
        return
      }
      const updated = tags.flatMap(tag => tag !== props.source ? [tag] : next ? [next] : [])
      await labels.save({ taskId, subId, revision, tags: [...new Set(updated)] })
      if (!active) return
      pending.value.shift()
      saved.value++
    }
    if (!active) return
    draft(true)
    emit('saved', next, saved.value)
  } catch (cause) {
    if (!active) return
    const failure = cause as { status?: number; response?: { status?: number } }
    conflict.value = (failure?.status ?? failure?.response?.status) === 409
    const title = eligible.value.get(pending.value[0]!.key) ?? '当前任务'
    error.value = '「' + title + '」' + (conflict.value ? '的标签已被修改，请重新读取后确认。' : '未能保存，请重试。')
  } finally { busy.value = false }
}
</script>

<template>
  <SettingsDialogShell :title="rename ? '重命名标签' : '删除标签'" appearance="compact"
    width="420px" height="auto" :close-disabled="busy" @close="emit('close')">
    <form id="todo-tag-form" class="tag-form" @submit.prevent="apply">
      <p v-if="rename">将同步修改你的 {{ total }} 项待办中的「{{ source }}」标签。</p>
      <p v-else>从你的 {{ total }} 项待办中删除「{{ source }}」标签？任务、子任务和其他标签都会保留。</p>
      <WaoField v-if="rename" v-slot="field" label="标签新名称" required
        :error="invalid ? '标签名称不能包含逗号或控制字符。' : ''"
        :hint="merging ? '已有同名标签，确认后将合并并去重。' : ''">
        <input ref="input" :id="field.id" v-model="name" aria-label="标签新名称" :aria-describedby="field.describedBy"
          :aria-invalid="field.invalid" maxlength="40" required autofocus :disabled="busy || !!saved"
          @input="draft()" @compositionstart="composition.start" @compositionend="composition.end" @keydown="composition.guard" />
      </WaoField>
      <p v-if="draftError" role="alert">无法读写本机草稿，请保持窗口打开。</p>
      <p v-if="!total" role="alert">此标签已不在你的待办中。</p>
      <p v-if="saved" role="status">已保存 {{ saved }} 项，剩余 {{ pending.length }} 项。</p>
      <p v-if="labels.error || error" role="alert">{{ labels.error || error }}</p>
    </form>
    <template #footer>
      <div class="tag-actions">
        <WaoButton :disabled="busy" @click="cancel">{{ saved ? '关闭' : '取消' }}</WaoButton>
        <WaoButton v-if="conflict || labels.error" :loading="busy" @click="reload">重新读取</WaoButton>
        <WaoButton v-else type="submit" form="todo-tag-form" :variant="rename ? 'primary' : 'danger'" :loading="busy" :disabled="disabled">
          {{ busy ? '保存中…' : error ? '重试剩余项' : !rename ? '删除标签' : merging ? '合并标签' : '保存' }}
        </WaoButton>
      </div>
    </template>
  </SettingsDialogShell>
</template>

<style scoped>
.tag-form { display:grid; gap:var(--wao-space-2); padding:var(--wao-space-2); overflow-wrap:anywhere; }
.tag-form p { margin:0; color:var(--wao-text-2); font-size:var(--wao-font-body); line-height:var(--wao-line-body); }
.tag-form [role=alert] { color:var(--wao-danger-strong); }
.tag-form input { box-sizing:border-box; }
.tag-actions { display:flex; justify-content:flex-end; gap:var(--wao-space-1); }
</style>
