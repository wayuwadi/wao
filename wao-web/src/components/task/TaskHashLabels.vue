<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useTaskLabelsStore } from '@/stores/taskLabels'
import { labelProblem, splitTaskTags } from '@/utils/taskLabelText'
import TaskLabelChoices from './TaskLabelChoices.vue'
import CellMenu from './CellMenu.vue'

type Field = HTMLInputElement | HTMLTextAreaElement
const props = defineProps<{
  anchor?: Field | null
  editor?: { add: (tag: string) => boolean; selected: string[] } | null
  disabled?: boolean
}>()
const tags = defineModel<string>('tags')
const labels = useTaskLabelsStore()
const selected = computed(() => tags.value !== undefined ? splitTaskTags(tags.value) : props.editor?.selected ?? [])
const choices = ref<InstanceType<typeof TaskLabelChoices>>()
const token = ref<{ start: number; end: number; query: string; text: string }>()
const error = ref('')
function close() {
  token.value = undefined
  error.value = ''
}
function detect() {
  const el = props.anchor
  close()
  if (!el || el.disabled || props.disabled || el.selectionStart !== el.selectionEnd) return
  const end = el.selectionStart ?? 0
  const left = el.value.slice(0, end)
  const match = /[#＃]([^#＃\s,，]{0,40})$/.exec(left)
  if (!match || /(?:https?:\/\/|www\.)\S*$/i.test(left) || /[#＃]$/.test(left.slice(0, match.index))) return
  token.value = { start: match.index, end, query: match[1]!, text: el.value }
  if (!labels.ready && !labels.loading && !labels.error) void labels.load()
}
function choose(tag: string) {
  const el = props.anchor
  const part = token.value
  if (!el || !part || el.disabled || el.value !== part.text) return close()
  const next = [...new Set([...selected.value, tag])]
  error.value = labelProblem(next)
  if (error.value) return
  if (tags.value !== undefined) tags.value = next.join('，')
  else if (!props.editor?.add(tag)) {
    error.value = '请先处理任务标签中未保存的修改'
    return
  }
  const start = part.end === el.value.length && el.value[part.start - 1] === ' ' ? part.start - 1 : part.start
  el.setRangeText('', start, part.end, 'end')
  close()
  el.dispatchEvent(new Event('input', { bubbles: true }))
  void nextTick(() => {
    if (el.isConnected && !el.disabled) {
      el.focus({ preventScroll: true })
      el.setSelectionRange(start, start)
    }
  })
}

watch([() => props.anchor, () => labels.identity, () => props.disabled], ([el], _, onCleanup) => {
  close()
  if (!el || props.disabled) return
  let composing = false
  function start() { composing = true }
  function end() { composing = false; detect() }
  function key(event: Event) {
    const e = event as KeyboardEvent
    if (!token.value || composing || e.isComposing || e.keyCode === 229) return
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Tab'].includes(e.key)) close()
    else choices.value?.keydown(e)
  }
  el.addEventListener('input', detect)
  el.addEventListener('click', detect)
  el.addEventListener('blur', close)
  el.addEventListener('compositionstart', start)
  el.addEventListener('compositionend', end)
  el.addEventListener('keydown', key, true)
  onCleanup(() => {
    el.removeEventListener('input', detect)
    el.removeEventListener('click', detect)
    el.removeEventListener('blur', close)
    el.removeEventListener('compositionstart', start)
    el.removeEventListener('compositionend', end)
    el.removeEventListener('keydown', key, true)
  })
}, { immediate: true, flush: 'post' })
</script>

<template>
  <CellMenu v-if="anchor && token" :anchor="anchor" :min-width="260" custom-content fit-content class="hash-labels"
    @close="close" @mousedown.prevent>
    <div class="hash-content">
      <div v-if="labels.error" role="alert">{{ labels.error }} <button type="button" @click="labels.load()">重新读取</button></div>
      <span v-else-if="!labels.ready">正在读取标签…</span>
      <TaskLabelChoices v-else ref="choices" :catalog="labels.catalog" :query="token.query" :selected="selected"
        add-only @choose="choose" />
      <div v-if="error" role="alert">{{ error }}</div>
    </div>
  </CellMenu>
</template>

<style scoped>
.hash-content { width:min(292px,calc(100vw - 32px)); padding:4px; box-sizing:border-box; color:var(--wao-text-2); }
.hash-content [role=alert] { color:var(--wao-danger-strong); }
</style>
