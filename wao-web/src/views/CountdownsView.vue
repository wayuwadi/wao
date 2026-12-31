<script setup lang="ts">
import { computed,ref,watch,onMounted,onBeforeUnmount } from 'vue'
import { useRoutinesStore } from '@/stores/routines'
import { newRoutine,type RoutineItem } from '@/api/personalRoutines'
import RoutineEditor from '@/components/routines/RoutineEditor.vue'
import DateCounterCard from '@/components/routines/DateCounterCard.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoEmptyState from '@/components/ui/WaoEmptyState.vue'
const store=useRoutinesStore(),status=ref('active'),category=ref(''),search=ref(''),editing=ref(false)
const summaries=computed(()=>new Map(store.state?.summaries.map(summary=>[summary.id,summary]) ?? []))
const keyword=computed(()=>search.value.trim().toLocaleLowerCase('zh-CN'))
const filtering=computed(()=>!!keyword.value||!!category.value||status.value!=='active')
function clearFilters(){search.value='';category.value='';status.value='active'}
const items=computed(()=>(store.state?.items||[]).filter(i=>i.kind==='countdown'&&i.status===status.value&&(!category.value||i.category===category.value)&&i.name.toLocaleLowerCase('zh-CN').includes(keyword.value)).sort((a,b)=>Number(b.pinned)-Number(a.pinned)||(Math.abs(summaries.value.get(a.id)?.days??Infinity)-Math.abs(summaries.value.get(b.id)?.days??Infinity))))
function edit(item?:RoutineItem){if(!store.drafts.countdown)store.edit(item??newRoutine('countdown',store.state!.today));editing.value=true}
async function action(item:RoutineItem,change:Partial<RoutineItem>){await store.save({...item,...change})}
let timer: ReturnType<typeof setInterval> | null = null
let windowBlurred = false
let lastRefreshAt = 0
const RESUME_THROTTLE_MS = 2_000
watch(()=>store.identity,()=>{editing.value=false;clearFilters();lastRefreshAt=Date.now();void store.load()},{immediate:true})
const isActive = () => (typeof document === 'undefined' || !document.hidden) && !windowBlurred
function refresh() {
  if (!isActive()) return
  lastRefreshAt = Date.now()
  void store.load()
}
function syncOnResume() {
  if (!isActive()) return
  if (Date.now() - lastRefreshAt < RESUME_THROTTLE_MS) return
  refresh()
}
function onWindowBlur() { windowBlurred = true }
function onWindowFocus() { windowBlurred = false; syncOnResume() }
function onVisibilityChange() { if (!document.hidden) syncOnResume() }
onMounted(() => {
  if (typeof window !== 'undefined') {
    window.addEventListener('blur', onWindowBlur)
    window.addEventListener('focus', onWindowFocus)
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange)
  }
  timer = setInterval(refresh, 60_000)
})
onBeforeUnmount(() => {
  if (timer) {
    clearInterval(timer)
    timer = null
  }
  if (typeof window !== 'undefined') {
    window.removeEventListener('blur', onWindowBlur)
    window.removeEventListener('focus', onWindowFocus)
  }
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', onVisibilityChange)
  }
})
</script>
<template><div class="routine-page">
 <header><WaoButton variant="primary" :disabled="!store.state" @click="edit()">添加日期</WaoButton></header>
 <p v-if="store.error" class="error" role="alert">{{store.error}} <WaoButton @click="store.load()">重试</WaoButton></p><p v-if="store.draftError" class="error" role="alert">{{store.draftError}}</p>
 <div v-if="!editing&&store.drafts.countdown?.revision" class="draft-banner">有未保存的日期草稿：{{store.drafts.countdown.name||'未命名'}} <WaoButton @click="editing=true">继续编辑</WaoButton><WaoButton @click="store.clear('countdown')">舍弃草稿</WaoButton></div>
 <div class="routine-toolbar"><input v-model="search" type="search" aria-label="搜索日期记录" placeholder="搜索日期名称" /><select v-model="category" aria-label="日期类型筛选"><option value="">全部类型</option><option value="countdown">倒数日</option><option value="anniversary">纪念日</option><option value="birthday">生日</option><option value="holiday">节日</option></select><select v-model="status" aria-label="日期状态筛选"><option value="active">进行中</option><option value="archived">已归档</option><option value="trash">回收站</option></select></div>
 <div v-if="!store.state && !store.error" class="wao-read-placeholder" aria-busy="true"></div>
 <WaoEmptyState v-else-if="store.state && !items.length && !store.error" :title="filtering?'没有符合条件的日期':'还没有进行中的日期'" :description="filtering?'试试其他关键词或类型，或清除筛选查看全部进行中的日期。':'添加一个值得期待或纪念的日子。'" :icon="filtering?'ri-search-line':'ri-calendar-event-line'"><template #actions><WaoButton v-if="filtering" @click="clearFilters">清除筛选</WaoButton><WaoButton v-else variant="primary" @click="edit()">添加日期</WaoButton></template></WaoEmptyState>
 <div class="date-grid"><DateCounterCard v-for="item in items" :key="item.id" :item="item" :summary="summaries.get(item.id)" @edit="edit(item)"><template #actions><WaoButton variant="ghost" :aria-label="`${item.pinned?'取消置顶':'置顶'} ${item.name}`" :disabled="store.busy" @click="action(item,{pinned:!item.pinned})"><i :class="item.pinned?'ri-pushpin-fill':'ri-pushpin-line'"></i></WaoButton><details><summary :aria-label="`${item.name} 更多操作`">•••</summary><div class="routine-menu"><button @click="edit(item)">编辑、样式与备注</button><button :disabled="store.busy" @click="action(item,{status:item.status==='active'?'archived':'active'})">{{item.status==='active'?'归档':'恢复到进行中'}}</button><button v-if="item.status!=='trash'" :disabled="store.busy" @click="action(item,{status:'trash'})">移入回收站</button></div></details></template></DateCounterCard></div>
 <RoutineEditor v-if="editing&&store.drafts.countdown" kind="countdown" @close="editing=false" />
</div></template>
<style scoped>
@import '@/styles/routines.css';
.date-grid {display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,220px),1fr));gap:var(--wao-space-2);align-items:start;}
</style>
