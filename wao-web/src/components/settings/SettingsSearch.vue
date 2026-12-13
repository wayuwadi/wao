<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue'
import { searchSettings } from '@/utils/settingsNavigation'

const props = defineProps<{ currentTab: string; desktop?: boolean }>()
const emit = defineEmits<{ navigate: [id: string] }>()
const query = ref('')
const input = ref<HTMLInputElement>()
const listId = useId()
const index = ref(0)
const results = computed(() => searchSettings(query.value, props.desktop))
watch(query, () => { index.value = 0 })
function reset() { query.value = '' }
function clear() {
  reset()
  void nextTick(() => input.value?.focus())
}
function onKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229 || !query.value) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    clear()
    return
  }
  if (!results.value.length || !['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) return
  event.preventDefault()
  event.stopPropagation()
  if (event.key === 'Enter') {
    emit('navigate', results.value[index.value]!.id)
    return
  }
  const count = results.value.length
  index.value = (index.value + (event.key === 'ArrowDown' ? 1 : -1) + count) % count
  document.getElementById(listId + '-' + index.value)?.scrollIntoView?.({ block: 'nearest' })
}
watch(() => props.currentTab, reset)
defineExpose({ reset })
</script>

<template>
  <div class="settings-search">
    <div class="search-box">
      <i class="ri-search-line" aria-hidden="true"></i>
      <input ref="input" v-model="query" role="combobox" aria-label="查找设置" placeholder="搜索设置"
        autocomplete="off" aria-autocomplete="list" :aria-expanded="!!query.trim()" :aria-controls="listId"
        :aria-activedescendant="results.length ? listId + '-' + index : undefined" @keydown="onKeydown" />
      <button v-if="query" class="clear-search" type="button" aria-label="清除搜索" @click="clear"><i class="ri-close-line"></i></button>
    </div>
    <div v-if="query.trim()" class="settings-search-results">
      <p role="status">{{ results.length ? `找到 ${results.length} 项设置` : '没有匹配项，试试“主题”或“提醒”。' }}</p>
      <div :id="listId" role="listbox" aria-label="设置搜索结果">
        <button v-for="(result, i) in results" :id="listId + '-' + i" :key="result.id" type="button"
          role="option" :aria-selected="index === i" @click="emit('navigate', result.id)">
          <i :class="result.icon" aria-hidden="true"></i>
          <span><strong>{{ result.label }}</strong><small>{{ result.category }}<template v-if="result.id === 'jenkins'"> · 新窗口打开</template></small></span>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.settings-search { position: relative; min-width: 0; }
.search-box { display: flex; align-items: center; gap: var(--wao-space-1); padding-inline: var(--wao-space-1); min-height: var(--wao-control-height); border: 1px solid var(--wao-line-control); border-radius: var(--wao-radius-control); background: var(--wao-bg-card); color: var(--wao-text-3); }
.search-box:focus-within { border-color: var(--wao-primary); }
.search-box input { flex: 1; width: 0; min-width: 0; background: transparent; border: none; outline: none; color: var(--wao-text); font-size: var(--wao-font-body); }
.settings-search-results { margin-top: var(--wao-space-1); max-height: 50dvh; overflow: auto; overscroll-behavior: contain; }
.settings-search-results p { padding: var(--wao-space-1); margin: 0; color: var(--wao-text-3); font-size: var(--wao-font-help); }
button { display: flex; align-items: center; gap: var(--wao-space-1); width: 100%; min-height: 44px; padding: var(--wao-space-1); border: 0; border-radius: var(--wao-radius-control); background: transparent; color: var(--wao-text); text-align: left; cursor: pointer; }
button:hover { background: var(--wao-bg-hover); }
button[aria-selected="true"] { background: var(--wao-primary-soft); color: var(--wao-primary-text); }
button > span { flex: 1; min-width: 0; overflow-wrap: anywhere; }
strong { display: block; font-size: var(--wao-font-body); font-weight: 600; }
small { display: block; color: var(--wao-text-3); font-size: var(--wao-font-caption); }
.clear-search { width: auto; min-height: 32px; }
@media (max-width: 650px) { .search-box input { font-size: var(--wao-font-reading); } }
</style>
