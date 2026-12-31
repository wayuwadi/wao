<script setup lang="ts">
import { computed,ref,watch,onMounted,onBeforeUnmount } from 'vue'
import { useRoute } from 'vue-router'
import { useRoutinesStore } from '@/stores/routines'
import { usePreferenceStore } from '@/stores/preferences'
import { habitScheduled,newRoutine,shiftDay,routineColors,type RoutineItem } from '@/api/personalRoutines'
import RoutineEditor from '@/components/routines/RoutineEditor.vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoField from '@/components/ui/WaoField.vue'
import WaoCard from '@/components/ui/WaoCard.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoEmptyState from '@/components/ui/WaoEmptyState.vue'
const store=useRoutinesStore(),preferences=usePreferenceStore(),route=useRoute(),selected=ref(''),status=ref('active'),group=ref<string|null>(null),editing=ref(false),logging=ref(false)
const allHabits=computed(()=>(store.state?.items||[]).filter(i=>i.kind==='habit'))
const groups=computed(()=>[...new Set(allHabits.value.map(i=>i.group||'其他'))])
const filtering=computed(()=>group.value!==null||status.value!=='active')
function clearFilters(){group.value=null;status.value='active'}
const items=computed(()=>allHabits.value.filter(i=>i.status===status.value&&(group.value===null||(i.group||'其他')===group.value)).sort((a,b)=>Number(b.pinned)-Number(a.pinned)||a.group.localeCompare(b.group,'zh-CN')))
const active=computed(()=>items.value.find(i=>i.id===selected.value)||items.value[0]),summary=computed(()=>active.value?store.summary(active.value.id):undefined)
const week=computed(()=>store.state?Array.from({length:7},(_,i)=>shiftDay(store.state!.today,i-6)):[])
const weekdays=computed(()=>preferences.weekStart==='周日'?['日','一','二','三','四','五','六']:['一','二','三','四','五','六','日'])
const monthDays=computed(()=>{if(!store.state)return [];const first=store.state.month+'-01',weekday=new Date(first+'T12:00:00Z').getUTCDay(),offset=preferences.weekStart==='周日'?weekday:(weekday+6)%7;return Array.from({length:42},(_,i)=>shiftDay(first,i-offset))})
const monthlyLogs=computed(()=>store.state?.logs.filter(l=>l.habitId===active.value?.id&&l.date.startsWith(store.state!.month)&&l.note).sort((a,b)=>b.date.localeCompare(a.date))||[])
const logRemote=computed(()=>store.logDraft?store.log(store.logDraft.habitId,store.logDraft.date):undefined)
const logConflict=computed(()=>store.logDraft&&(logRemote.value?.revision||0)!==store.logDraft.revision)
function done(item:RoutineItem,day:string){const log=store.log(item.id,day);return !!log&&log.amount>=log.target}
function canCheck(item:RoutineItem,day:string){return item.status==='active'&&day<=store.state!.today&&habitScheduled(item,day)}
function edit(item?:RoutineItem){if(!store.drafts.habit)store.edit(item??newRoutine('habit',store.state!.today));editing.value=true}
async function check(item:RoutineItem,day:string,forceLog=false){
 if(store.logDraft){logging.value=true;return}
 const existing=store.log(item.id,day)
 store.logDraft={habitId:item.id,date:day,revision:existing?.revision||0,amount:forceLog?existing?.amount||0:done(item,day)?0:existing?.target??item.target,target:existing?.target??item.target,note:existing?.note||''}
 if(forceLog||item.autoLog||item.target>1){logging.value=true;return}
 if(!await store.saveLog())logging.value=true
}
async function saveLog(){if(await store.saveLog())logging.value=false}
function changeMonth(value:number){const d=new Date(store.state!.month+'-01T12:00:00Z');d.setUTCMonth(d.getUTCMonth()+value);void store.load(d.toISOString().slice(0,7))}
async function action(item:RoutineItem,change:Partial<RoutineItem>){await store.save({...item,...change})}
let timer: ReturnType<typeof setInterval> | null = null
let windowBlurred = false
let lastRefreshAt = 0
const RESUME_THROTTLE_MS = 2_000
watch(()=>store.identity,()=>{selected.value='';clearFilters();editing.value=false;logging.value=false;lastRefreshAt=Date.now();void store.load()},{immediate:true})
watch(()=>route.query.habit,value=>{if(typeof value==='string')selected.value=value},{immediate:true})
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
 <header><div><h1>习惯打卡</h1><p>每天一点点，让进步看得见。</p></div><WaoButton variant="primary" :disabled="!store.state" @click="edit()">添加习惯</WaoButton></header>
 <p v-if="store.error" role="alert" class="error">{{store.error}} <WaoButton @click="store.load()">重试</WaoButton></p><p v-if="store.draftError" role="alert" class="error">{{store.draftError}}</p>
 <div v-if="!editing&&store.drafts.habit?.revision" class="draft-banner">有未保存的习惯草稿 <WaoButton @click="editing=true">继续编辑</WaoButton><WaoButton @click="store.clear('habit')">舍弃草稿</WaoButton></div>
 <div v-if="store.logDraft" class="draft-banner">有未保存的打卡日志（{{store.logDraft.date}}） <WaoButton @click="logging=true">继续填写</WaoButton><WaoButton @click="store.logDraft=null">舍弃日志草稿</WaoButton></div>
 <div class="routine-toolbar"><select v-model="group" aria-label="习惯分组筛选"><option :value="null">全部分组</option><option v-for="g in groups" :key="g" :value="g">{{g||'其他'}}</option></select><select v-model="status" aria-label="习惯状态筛选"><option value="active">进行中</option><option value="archived">已归档</option><option value="trash">回收站</option></select></div>
 <div v-if="!store.state && !store.error" class="wao-read-placeholder" aria-busy="true"></div>
 <WaoEmptyState v-else-if="store.state && !items.length && !store.error" :title="filtering?'没有符合条件的习惯':'还没有进行中的习惯'" :description="filtering?'换个分组或状态，查看已有的习惯。':'选择一个小目标，从今天开始。'" icon="ri-seedling-line"><template #actions><WaoButton v-if="filtering" @click="clearFilters">清除筛选</WaoButton><WaoButton v-else variant="primary" @click="edit()">添加习惯</WaoButton></template></WaoEmptyState>
 <div v-if="items.length" class="habit-layout">
  <section aria-label="习惯清单"><div class="week-strip"><span v-for="day in week" :key="day">{{['日','一','二','三','四','五','六'][new Date(day+'T12:00:00Z').getUTCDay()]}}<b>{{day.slice(8)}}</b></span></div>
   <WaoCard v-for="item in items" :key="item.id" class="habit-row" :class="[item.style,{selected:active?.id===item.id}]" :style="{'--habit-color':routineColors[item.color]}"><button class="habit-name" @click="selected=item.id"><span>{{item.emoji||'🌱'}}</span><div><strong>{{item.name}}</strong><small>{{item.group||'其他'}} · 累计 {{store.summary(item.id)?.total||0}} 天 · 连续 {{store.summary(item.id)?.streak||0}} {{store.summary(item.id)?.streakUnit||'次'}}</small></div></button><div class="day-dots"><button v-for="day in week" :key="day" :class="{done:done(item,day)}" :disabled="store.busy||!canCheck(item,day)" :aria-label="`${item.name} ${day} ${done(item,day)?'撤销打卡':'打卡'}`" @click="check(item,day)">{{done(item,day)?'✓':'·'}}</button></div></WaoCard>
  </section>
  <section v-if="active" class="habit-detail" aria-label="习惯详情"><header><h2>{{active.emoji}} {{active.name}}</h2><details><summary :aria-label="`${active.name} 更多操作`">•••</summary><div class="routine-menu"><button @click="edit(active)">编辑习惯与样式</button><button :disabled="store.busy" @click="action(active,{pinned:!active.pinned})">{{active.pinned?'取消置顶':'置顶'}}</button><button :disabled="store.busy" @click="action(active,{status:active.status==='active'?'archived':'active'})">{{active.status==='active'?'归档':'恢复到进行中'}}</button><button v-if="active.status!=='trash'" :disabled="store.busy" @click="action(active,{status:'trash'})">移入回收站</button></div></details></header>
   <p class="habit-target">目标 {{active.target}} {{active.unit}} · {{active.frequency==='weekly'?`每周 ${active.weeklyTarget} 天`:active.frequency==='interval'?`每隔 ${active.intervalDays} 天`:'按计划星期'}}<span v-if="active.frequency==='weekly'"> · 本周 {{summary?.weekCount||0}} / {{active.weeklyTarget}} 天</span></p>
   <div class="habit-actions"><WaoButton :disabled="store.busy||!canCheck(active,store.state!.today)" variant="primary" @click="check(active,store.state!.today)">{{done(active,store.state!.today)?'今天已完成 · 撤销':'今日打卡'}}</WaoButton><WaoButton :disabled="!canCheck(active,store.state!.today)" @click="check(active,store.state!.today,true)">写日志</WaoButton></div>
   <div class="habit-stats"><div><small>本月打卡</small><b>{{summary?.monthCount||0}} 天</b></div><div><small>总打卡</small><b>{{summary?.total||0}} 天</b></div><div><small>本月完成率</small><b>{{summary?.monthRate||0}}%</b></div><div><small>当前连续 / 最长</small><b>{{summary?.streak||0}} / {{summary?.bestStreak||0}} {{summary?.streakUnit}}</b></div></div>
   <WaoCard class="habit-calendar"><div class="month-switch"><WaoButton aria-label="上个月" @click="changeMonth(-1)">‹</WaoButton><input type="month" aria-label="打卡月份" :value="store.state!.month" min="2000-01" max="2100-12" @change="store.load(($event.target as HTMLInputElement).value)" /><WaoButton aria-label="下个月" @click="changeMonth(1)">›</WaoButton></div><div class="calendar-grid"><small v-for="d in weekdays" :key="d">{{d}}</small><button v-for="day in monthDays" :key="day" :class="{outside:!day.startsWith(store.state!.month),done:done(active,day),today:day===store.state!.today}" :disabled="store.busy||!day.startsWith(store.state!.month)||!canCheck(active,day)" :aria-label="`${day} 打卡详情`" @click="check(active,day,true)"><span>{{Number(day.slice(8))}}</span><b>{{done(active,day)?'✓':store.log(active.id,day)?.amount||'·'}}</b></button></div><p class="calendar-hint">点击日期补卡或写日志；未来和非计划日期不可打卡。</p></WaoCard>
   <section class="habit-logs"><h2>{{store.state!.month}} 打卡日志</h2><p v-if="!monthlyLogs.length">这个月还没有填写日志。</p><article v-for="log in monthlyLogs" :key="log.date"><time>{{log.date}} · {{log.amount}} {{active.unit}}</time><p>{{log.note}}</p><WaoButton :disabled="!canCheck(active,log.date)" @click="check(active,log.date,true)">编辑日志</WaoButton></article></section><p v-if="active.note" class="habit-note">{{active.note}}</p>
  </section>
 </div>
 <RoutineEditor v-if="editing&&store.drafts.habit" kind="habit" @close="editing=false" />
 <SettingsDialogShell v-if="logging&&store.logDraft" title="打卡日志" width="560px" height="auto" @close="!store.busy&&(logging=false)"><div class="log-form" :inert="store.busy"><p>{{store.item(store.logDraft.habitId)?.name}} · {{store.logDraft.date}}</p><p v-if="store.error" role="alert" class="error">{{store.error}}</p><div v-if="logConflict" role="alert"><p>云端已更新：{{logRemote?.amount||0}}，{{logRemote?.note||'无日志'}}。本机输入仍保留。</p><WaoButton @click="store.logDraft.revision=logRemote?.revision||0">采用最新版本，保留本机输入</WaoButton></div><WaoField label="完成数量" :hint="`当天目标 ${store.logDraft.target}；填写 0 可撤销打卡`" v-slot="f"><input :id="f.id" v-model.number="store.logDraft.amount" type="number" min="0" max="1000000" /></WaoField><WaoField label="日志" v-slot="f"><textarea :id="f.id" v-model="store.logDraft.note" rows="5" maxlength="5000" /></WaoField></div><template #footer><WaoButton @click="logging=false">关闭并保留草稿</WaoButton><WaoButton variant="primary" :loading="store.busy" :disabled="!!logConflict||!!store.draftError" @click="saveLog">保存打卡</WaoButton></template></SettingsDialogShell>
</div></template>
<style scoped>
@import '@/styles/routines.css';
.habit-layout{display:grid;grid-template-columns:minmax(0,1.2fr) minmax(0,1fr);gap:var(--wao-space-3);align-items:start;}.habit-row{padding:var(--wao-space-2);margin-bottom:var(--wao-space-2);}.habit-row.soft{background:color-mix(in srgb,var(--habit-color) 8%,var(--wao-bg-card));}.habit-row.outline{border-color:var(--habit-color);}.habit-row.selected{border-color:var(--habit-color);}.habit-name{display:flex;align-items:center;gap:var(--wao-space-2);text-align:left;min-height:44px;color:var(--wao-text);font:inherit;background:none;border:0;cursor:pointer;width:100%;overflow-wrap:anywhere;}.habit-name>span{font-size:28px;}.habit-name small{display:block;margin-top:var(--wao-space-1);color:var(--wao-text-3);}.week-strip,.day-dots{display:grid;grid-template-columns:repeat(7,1fr);gap:var(--wao-space-1);text-align:center;}.week-strip{margin-bottom:var(--wao-space-2);color:var(--wao-text-3);}.week-strip b{display:block;}.day-dots{margin-top:var(--wao-space-2);}.day-dots button{min-width:0;min-height:44px;border:1px solid var(--wao-line);border-radius:var(--wao-radius-control);background:var(--wao-bg-sub);font:inherit;color:var(--wao-text-3);cursor:pointer;}.day-dots .done{background:var(--habit-color);color:var(--wao-on-primary);}.day-dots button:disabled{cursor:default;opacity:.5;}
.habit-detail>header{margin-bottom:var(--wao-space-1);}.habit-detail h2{overflow-wrap:anywhere;}.habit-target,.calendar-hint,.habit-logs>p{color:var(--wao-text-3);font-size:var(--wao-font-help);}.habit-actions{display:flex;align-items:center;gap:var(--wao-space-1);flex-wrap:wrap;}.habit-actions a{color:var(--wao-primary-text);padding:var(--wao-space-1);}.habit-stats{display:grid;grid-template-columns:1fr 1fr;gap:var(--wao-space-2);margin:var(--wao-space-3) 0;}.habit-stats>div{background:var(--wao-bg-sub);padding:var(--wao-space-2);border-radius:var(--wao-radius-card);}.habit-stats b{display:block;font-size:22px;margin-top:var(--wao-space-1);}.habit-stats small{color:var(--wao-text-3);}.habit-calendar{padding:var(--wao-space-2);}.month-switch{display:flex;justify-content:space-between;gap:var(--wao-space-1);}.month-switch input{width:100%;}.calendar-grid{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:var(--wao-space-1);text-align:center;margin-top:var(--wao-space-2);}.calendar-grid button{background:var(--wao-bg-sub);border:1px solid transparent;border-radius:var(--wao-radius-control);font:inherit;color:var(--wao-text);min-height:52px;min-width:0;padding:0;cursor:pointer;}.calendar-grid b{display:block;}.calendar-grid .done{background:var(--wao-primary-soft);color:var(--wao-primary-text);}.calendar-grid .today{border-color:var(--wao-primary);}.calendar-grid .outside{opacity:.3;}.calendar-grid button:disabled{color:var(--wao-text-weak);cursor:default;}.habit-logs{margin-top:var(--wao-space-3);}.habit-logs article{border-bottom:1px solid var(--wao-line);padding:var(--wao-space-2) 0;}.habit-logs article p,.habit-note{white-space:pre-wrap;overflow-wrap:anywhere;}.habit-logs time{color:var(--wao-text-3);font-size:var(--wao-font-help);}.log-form{display:grid;gap:var(--wao-space-2);padding:var(--wao-space-3);}
@media(max-width:1000px){.habit-layout{grid-template-columns:1fr;}}@media(max-width:390px){.calendar-grid,.day-dots{gap:2px;}.habit-calendar{padding:var(--wao-space-1);}.log-form{padding:var(--wao-space-2);}.log-form :deep(input),.log-form :deep(textarea){font-size:var(--wao-font-card-title);}}
</style>
