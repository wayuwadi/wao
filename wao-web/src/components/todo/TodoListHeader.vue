<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import { useInputComposition } from '@/composables/inputComposition'
import TaskHashLabels from '@/components/task/TaskHashLabels.vue'
import TaskLabelChip from '@/components/task/TaskLabelChip.vue'
import { splitTaskTags } from '@/utils/taskLabelText'
import TodayDates from '@/components/routines/TodayDates.vue'
import TodoViewControls from './TodoViewControls.vue'
import TodoQuickNlpChips from './TodoQuickNlpChips.vue'
import type { TodoQuickNlpResult } from '@/utils/todoQuickNlp'
import type { TodoViewSettings, TodoDisplaySettings } from '@/utils/todoViewSettings'
const props=withDefaults(defineProps<{ saved?:boolean; heading:string; count:number; selection:string; navigationCollapsed:boolean; creating:boolean; error:string; view:TodoViewSettings; display:TodoDisplaySettings; syncError:string; destination:string; preferencesReady?:boolean; nlpPreview?:TodoQuickNlpResult | null }>(),{preferencesReady:true,nlpPreview:null})
const query=defineModel<string>('query',{default:''})
const tags=defineModel<string>('tags',{default:''})
const quick=defineModel<string>('quick',{required:true})
const emit=defineEmits<{ navigation:[]; add:[]; protect:[]; view:[Partial<TodoViewSettings>]; display:[Partial<TodoDisplaySettings>]; retry:[]; 'dismiss-nlp-date':[]; 'dismiss-nlp-priority':[] }>()
const composition=useInputComposition(),quickInput=ref<HTMLInputElement>(),quickForm=ref<HTMLFormElement>()
const searchInput=ref<HTMLInputElement>()
const searchComposition=useInputComposition()
const searchButton=ref<HTMLButtonElement>()
function focusSearch(){
  searchInput.value?.focus({preventScroll:true})
  searchInput.value?.select()
}
function clearSearch(){query.value='';void nextTick(()=>searchInput.value?.focus({preventScroll:true}))}
function onSearchEscape(event: KeyboardEvent) {
  if (searchComposition.active(event)) { event.stopPropagation(); return }
  event.preventDefault()
  event.stopPropagation()
  if (query.value) return clearSearch()
  void nextTick(()=>searchButton.value?.focus())
}
watch(()=>props.selection,()=>{ composition.end(); searchComposition.end() })
let restoreInput=false
function submit(){if(!composition.active()&&!props.creating&&quick.value.trim())emit('add')}
watch(()=>props.creating,async (creating,wasCreating)=>{
 if(creating){restoreInput=!!quickForm.value?.contains(document.activeElement);return}
 if(!wasCreating||!restoreInput)return
 restoreInput=false
 await nextTick()
 if(document.activeElement===document.body||quickForm.value?.contains(document.activeElement)) {
  const target=quickInput.value?.disabled ? quickForm.value?.querySelector<HTMLButtonElement>('button:not(:disabled)') : quickInput.value
  target?.focus({preventScroll:true})
 }
})
</script>
<template>
 <div class="todo-list-header">
  <header data-tauri-drag-region="deep">
   <div class="heading-line">
    <button v-if="navigationCollapsed" class="navigation-toggle" aria-label="展开待办导航" :aria-expanded="false" aria-controls="todo-navigation" @click="$emit('navigation')"><i class="ri-layout-left-line" aria-hidden="true" /></button>
    <h1 :title="heading">{{heading}}</h1><span class="count">{{count}}</span>
   </div>
   <div class="toolbar-line">
    <div class="task-search" role="search" aria-label="待办任务">
     <input ref="searchInput" v-model="query" type="search" aria-label="搜索任务" placeholder="搜索任务" @compositionstart="searchComposition.start" @compositionend="searchComposition.end" @keydown.esc="onSearchEscape" />
     <button v-if="query" aria-label="清空搜索" title="清空搜索" @click="clearSearch" type="button"><i class="ri-close-line" aria-hidden="true" /></button>
    </div>
    <button v-if="!['completed','abandoned'].includes(selection)" type="button" class="completed-toggle" :aria-pressed="view.showDone" :disabled="!preferencesReady"
      aria-label="显示已完成" :title="view.showDone?'隐藏已完成':'显示已完成'" @click="$emit('view',{showDone:!view.showDone})">
      <i class="ri-checkbox-circle-line" aria-hidden="true" /><span>显示已完成</span>
    </button>
    <TodoViewControls :ready="preferencesReady" :selection="selection" :view="view" :display="display" :sync-error="syncError" @view="$emit('view',$event)" @display="$emit('display',$event)" @retry="$emit('retry')" />
    <button type="button" ref="searchButton" class="search-toggle" aria-label="聚焦搜索框" title="聚焦搜索框" @click="focusSearch"><i class="ri-search-line" aria-hidden="true" /></button>
   </div>
  </header>
  <TodayDates v-if="selection==='today'" />
  <form v-if="view.layout!=='quadrant' && !['completed','abandoned'].includes(selection)" ref="quickForm" class="quick-add" @submit.prevent="submit"><i class="ri-add-line" aria-hidden="true" /><input ref="quickInput" v-model="quick" aria-label="添加任务" :placeholder="`添加任务到「${destination}」`" :disabled="creating || saved" @input="$emit('protect')" @compositionstart="composition.start" @compositionend="composition.end" @keydown="composition.guard" /><button :disabled="creating||!quick.trim()">{{creating?'保存中…':saved?'重试标签':'添加'}}</button></form>
  <TodoQuickNlpChips
    v-if="nlpPreview && view.layout!=='quadrant' && !['completed','abandoned'].includes(selection) && !saved"
    :parsed="nlpPreview"
    :disabled="creating"
    @dismiss-date="$emit('dismiss-nlp-date')"
    @dismiss-priority="$emit('dismiss-nlp-priority')"
  />
  <TaskHashLabels :anchor="quickInput" v-model:tags="tags" :disabled="creating || saved" />
  <div v-if="quickInput && tags" class="quick-tags">
    <TaskLabelChip v-for="tag in splitTaskTags(tags)" :key="tag" :tag="tag" removable :disabled="creating"
      @remove="tags=splitTaskTags(tags).filter(t=>t!==tag).join('，')" />
  </div>
  <p v-if="error" role="alert">{{error}}</p>
 </div>
</template>
<style scoped>
.completed-toggle,.search-toggle { display:inline-flex; align-items:center; justify-content:center; gap:4px; flex-shrink:0; white-space:nowrap; min-width:30px; }
.toolbar-line i { font-size:var(--wao-font-card-title); }
.task-search {
 display:flex; align-items:center; gap:calc(var(--wao-space-1) / 2); flex:1 1 auto; width:clamp(108px,32cqw,180px); min-width:86px; box-sizing:border-box;
 min-height:var(--wao-control-height); padding-inline:var(--wao-space-1);
 color:var(--wao-text-3); background:var(--wao-bg-sub); border:1px solid var(--wao-line-control); border-radius:var(--wao-radius-control);
}
.task-search:focus-within { border-color:var(--wao-primary); }
.task-search input { min-height:0; padding-block:calc(var(--wao-space-1) / 2); appearance:none; }
.task-search input:focus-visible { outline:none; }
.task-search input::placeholder { color:var(--wao-text-3); }
.task-search input::-webkit-search-cancel-button { display:none; }
.task-search button { flex-shrink:0; padding:0; min-width:28px; min-height:28px; }

.todo-list-header { container-type:inline-size; flex-shrink:0; min-width:0; padding-bottom:var(--wao-space-1); font:400 var(--wao-font-body)/1.5 var(--wao-font); }
header { display:flex; align-items:center; gap:4px var(--wao-space-1); margin-bottom:6px; }
.heading-line,.toolbar-line { display:flex; align-items:center; gap:4px; min-width:0; }
.heading-line { flex:1 0 90px; }
.toolbar-line { flex:0 1 auto; margin-left:auto; justify-content:flex-end; }
h1 { max-width:100%; margin:0; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:var(--wao-font-section); font-weight:var(--wao-weight-heading); line-height:var(--wao-line-heading); }
.count { color:var(--wao-text-3); font-size:var(--wao-font-caption); margin-inline:2px 6px; }
button { border:0; border-radius:var(--wao-radius-control); background:transparent; padding:var(--wao-space-1); color:var(--wao-text); font:inherit; cursor:pointer; }
button:hover { background:var(--wao-bg-hover); }button[aria-pressed=true] { background:var(--wao-primary-soft); color:var(--wao-primary-text); }button:disabled { opacity:.5; cursor:default; }
.quick-add { display:flex; align-items:center; gap:var(--wao-space-1); padding-inline:var(--wao-space-1); min-width:0; border-radius:var(--wao-radius-control); }
.quick-tags { display:flex; align-items:center; flex-wrap:wrap; gap:6px; margin:6px var(--wao-space-1) 0; }
.quick-add { background:var(--wao-bg-sub); }
input { flex:1; width:0; min-width:0; padding:var(--wao-space-1) 0; min-height:24px; border:0; background:transparent; color:var(--wao-text); font:inherit; }
.quick-add button { color:var(--wao-primary-text); }.navigation-toggle { flex-shrink:0; }
button:focus-visible,input:focus-visible { outline:2px solid var(--wao-primary); outline-offset:2px; }
p { margin:var(--wao-space-1) 0 0; color:var(--wao-danger-strong); }
@container(max-width:430px) { .completed-toggle span { display:none; } }
@container(max-width:340px) {
 header { flex-wrap:wrap; }
 .toolbar-line { flex-basis:100%; }
}
@media (pointer:fine) {
 header { color:var(--wao-text-2); font-size:var(--wao-font-help); }
 h1 { color:var(--wao-text); }
 button { padding:2px 6px; min-height:30px; color:inherit; }
 .task-search,.toolbar-line :deep(.control) { min-height:30px; }
 .toolbar-line :deep(.control) { width:30px; }
 .quick-add input { padding-block:4px; min-height:32px; }
 .quick-add button { font-size:var(--wao-font-help); }
}
@media(pointer:coarse) { button,.task-search button { min-height:44px; min-width:44px; } .task-search { min-height:46px; } .task-search button { min-width:44px; } }
</style>
