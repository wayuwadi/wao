<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import TaskLabelChip from './TaskLabelChip.vue'

const props = defineProps<{
  catalog: string[]
  selected: string[]
  query: string
  disabled?: boolean
  addOnly?: boolean
}>()
const emit = defineEmits<{ choose: [tag: string] }>()
const query = computed(() => props.query.trim())
const choices = computed(() => {
  const tags = [...new Set([...props.catalog, ...props.selected])]
  const matches = tags.filter(tag => tag.toLowerCase().includes(query.value.toLowerCase()))
  const create = query.value && !tags.includes(query.value) && !/[,，\u0000-\u001f\u007f-\u009f]/.test(query.value) && query.value.length <= 40
  return [...matches.map(tag => ({ tag, newTag: false })), ...(create ? [{ tag: query.value, newTag: true }] : [])]
})
const active = ref(-1)
const grid = ref<HTMLElement>()
watch(choices, () => { active.value = -1 })
function keydown(event: KeyboardEvent) {
  if (!choices.value.length || props.disabled || event.isComposing || event.keyCode === 229) return
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    const n = choices.value.length
    active.value = (active.value < 0 ? (event.key === 'ArrowDown' ? 0 : n - 1)
      : (active.value + (event.key === 'ArrowDown' ? 1 : -1) + n) % n)
    grid.value?.querySelectorAll('button')[active.value]?.scrollIntoView?.({ block: 'nearest' })
  } else if (event.key === 'Enter' && (active.value >= 0 || (props.addOnly && query.value))) {
    const choice = choices.value[active.value] ?? choices.value.find(item => item.tag === query.value) ?? choices.value[0]!
    emit('choose', choice.tag)
  } else return
  event.preventDefault()
  event.stopImmediatePropagation()
}
defineExpose({ keydown })
</script>

<template>
  <div ref="grid" class="suggestions" role="group" aria-label="可选标签">
    <button v-for="({ tag, newTag }, index) in choices" :key="tag" type="button"
      :aria-label="(newTag ? '新建标签 ' : '') + tag" :aria-pressed="selected.includes(tag)"
      :class="{ active: index === active }" :disabled="disabled" @mousedown.prevent @click="emit('choose', tag)">
      <i v-if="selected.includes(tag)" class="ri-check-line" aria-hidden="true" />
      <span v-if="newTag">新建</span>
      <TaskLabelChip :tag="tag" />
    </button>
    <span v-if="!choices.length && !query">输入名称新建标签</span>
  </div>
</template>

<style scoped>
.suggestions { display:flex; gap:6px; flex-wrap:wrap; max-height:176px; overflow:auto; padding:2px; color:var(--wao-text-3); font:400 var(--wao-font-help)/1.5 var(--wao-font); }
button {
  display:inline-flex; align-items:center; gap:4px; padding:2px; min-width:0; max-width:100%; cursor:pointer;
  background:transparent; color:var(--wao-text-2); border:1px solid transparent; border-radius:var(--wao-radius-pill); font:inherit;
}
button[aria-pressed=true] { border-color:var(--wao-line-strong); color:var(--wao-text); padding-left:6px; }
button:hover,button.active,button:focus-visible { border-color:var(--wao-primary); }
button > span:first-child:not(.label-chip) { padding-left:4px; white-space:nowrap; }
button:disabled { opacity:.65; cursor:default; }
@media(pointer:coarse) { button { min-height:44px; min-width:44px; } }
</style>
