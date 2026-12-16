<script setup lang="ts">
import { onBeforeUnmount, ref, useId, watch } from 'vue'
import ChatShareDialog from '@/components/chat/ChatShareDialog.vue'
import type { ShareSource } from '@/utils/chatSnapshot'
import ContextActionMenu from '@/components/ui/ContextActionMenu.vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import TaskQuickActionDialog from './TaskQuickActionDialog.vue'
import type { TaskMenuAction } from '@/api/taskMenu'
import { deadlineFeedback } from '@/composables/taskChangeFeedback'
import { toast } from '@/composables/toast'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import { useProjectItemActions } from '@/composables/projectItemActions'
import { PROJECT_PRIORITY_COLORS, PROJECT_PRIORITY_LABELS, TASK_MENU_STATUSES, taskProgressStatus } from '@/utils/projectStatusPresentation'
import { shareUrl } from '@/utils/share'
import { copyText } from '@/utils/clipboard'
import { shiftDay } from '@/utils/taskDeadline'
import { todayIso } from '@/utils/time'
import type { Task, Priority } from '@/types'
import type { ContextAction } from '@/types/contextAction'
import type { ProjectItemRefs } from '@/utils/projectWorkItems'

const chatSource = ref<ShareSource>()
const props=defineProps<{itemRefs?:ProjectItemRefs}>()
const emit=defineEmits<{ dateChanging:[id:string]; statusChanging:[id:string]; changed:[] }>()
const data=useDataStore(), session=useSessionStore(), ui=useUiStore()
const actions=useProjectItemActions(()=>props.itemRefs)
const menu=ref<InstanceType<typeof ContextActionMenu>>()
const formId=useId()
const target=ref<Task>(), mode=ref<''|'date'|'delete'|'abandon'|'note'|'error'>('')
const date=ref(''), saving=ref(false), error=ref('')
const quick=ref<{taskId:string;subId?:string;mode:'child'}>()
const source=ref<{taskId:string;subId?:string}>({taskId:''})
let identityEpoch=0, alive=true
onBeforeUnmount(()=>{alive=false;identityEpoch++})
function close(){menu.value?.close()}
watch([()=>session.userId,()=>session.account?.accountId],()=>{identityEpoch++;date.value='';close();mode.value='';quick.value=undefined;target.value=undefined;source.value={taskId:''};saving.value=false;error.value=''},{flush:'sync'})
function dialog(value:'date'|'delete'|'abandon'|'note') {
 if(!target.value)return
 mode.value=value;error.value='';date.value=target.value.due||todayIso()
}
async function run(change:(current:()=>boolean)=>void|Promise<void>, kind:'date'|'priority'|'status'|'operation'='operation'):Promise<boolean> {
 const task=target.value, epoch=identityEpoch
 const current=()=>alive && epoch===identityEpoch
 if(!task||saving.value)return false
 const ref=actions.source(task.id)
 saving.value=true;error.value=''
 try {
  if(actions.busy(task.id))throw new Error('任务正在保存或移动，请稍后重试')
  if(!data.taskById(ref.taskId)||(ref.subId&&!data.subById(ref.taskId,ref.subId)))throw new Error('任务已不存在')
  if(data.taskSaveState(ref.taskId)==='error')throw new Error('请先在任务详情中处理已有的保存问题')
  if(kind==='date')emit('dateChanging',task.id)
  if(kind==='status')emit('statusChanging',task.id)
  await change(current)
  if(!current())return false
  if(kind==='date'||kind==='operation')await data.flushTask(ref.taskId)
  if(!current())return false
  if(data.taskSaveState(ref.taskId)==='error')throw new Error(data.taskSaveError(ref.taskId)||'修改尚未保存，已保留草稿')
  mode.value=''
  return true
 }catch(e){if(current()){error.value=e instanceof Error?e.message:'操作失败，请重试';if(!mode.value)mode.value='error'}return false}
 finally{if(current())saving.value=false}
}
async function setDate(value:string) {
 const ref={...source.value}, epoch=identityEpoch
 const before=ref.subId?data.subById(ref.taskId,ref.subId)?.due:data.taskById(ref.taskId)?.due
 const saved=await run(()=>{if(ref.subId)data.updateSub(ref.taskId,ref.subId,{due:value});else data.patchTask(ref.taskId,{due:value})},'date')
 if(saved && alive && epoch===identityEpoch)deadlineFeedback([{...ref,before,after:value}])
}
async function apply(){
 if(mode.value==='abandon'||mode.value==='note'){await menuAction(mode.value);return}
 if(mode.value==='delete'){await remove();return}
 if(mode.value==='date'){await setDate(date.value);return}
}
async function remove(){
 if(saving.value||!target.value)return
 const ref={...source.value}, epoch=identityEpoch
 const current=()=>alive && epoch===identityEpoch
 saving.value=true;error.value=''
 try{
  if(data.movingTask||data.movingSubtasks||data.taskSaveState(ref.taskId)==='saving')throw new Error('任务正在保存或移动，请稍后重试')
  if(ref.subId){
   if(data.subById(ref.taskId,ref.subId))data.removeSub(ref.taskId,ref.subId)
   await data.flushTask(ref.taskId)
   if(!current())return
   if(data.taskSaveState(ref.taskId)==='error')throw new Error(data.taskSaveError(ref.taskId)||'删除尚未保存，请重试')
  }else if(!await data.deleteTask(ref.taskId))throw new Error('删除失败，任务已保留，请重试')
  if(current())mode.value=''
 }catch(e){if(current())error.value=e instanceof Error?e.message:'删除失败，请重试'}
 finally{if(current())saving.value=false}
}
async function menuAction(action:Exclude<TaskMenuAction,'duplicate'>) {
 const ref={...source.value}
 await run(async(current)=>{
   await data.taskMenuOperation(ref.taskId,ref.subId,action)
   if(!current())return
   emit('changed')
   toast(({abandon:'已移至已放弃',restore:'已重新开始',note:'已转换为笔记，保留在当前清单',task:'已转换为任务'})[action],'ri-check-line')
 })
}
function openAt(event:MouseEvent|KeyboardEvent,task:Task,extra:ContextAction[]=[]) {
 if(saving.value)return
 target.value=task;error.value=''
 const ref=actions.source(task.id), disabled=actions.busy(task.id)||saving.value
 source.value={taskId:ref.taskId,subId:ref.subId}
 const today=todayIso(), note=task.workItemType==='note', abandoned=task.status==='已放弃'
 const hasChildren=task.subs.length>0||data.tasks.some(t=>t.parentTaskId===task.id)
 const statuses: ContextAction[] = note || abandoned ? [] : TASK_MENU_STATUSES
   .map(({ status, label, icon }) => ({
     id: 'status-' + status, quickGroup: '状态', label, icon,
     checked: taskProgressStatus(task.status) === status, disabled,
     run: async () => {
       await run(() => taskProgressStatus(task.status) !== status ? actions.status(task.id, status) : undefined, 'status')
     },
   }))
 const items:ContextAction[]=[
  {id:'today',label:'今天',icon:'ri-sun-line',quickGroup:'日期',disabled,run:()=>setDate(today)},
  {id:'tomorrow',label:'明天',icon:'ri-sun-foggy-line',quickGroup:'日期',disabled,run:()=>setDate(shiftDay(today,1))},
  {id:'week',label:'一周后',icon:'ri-calendar-event-line',quickGroup:'日期',disabled,run:()=>setDate(shiftDay(today,7))},
  {id:'date',label:'选择日期',icon:'ri-calendar-2-line',quickGroup:'日期',disabled,run:()=>dialog('date')},
  {id:'clear-date',label:'清除日期',icon:'ri-calendar-close-line',quickGroup:'日期',disabled:disabled||!task.due,run:()=>setDate('')},
  ...(['P0','P1','P2','P3'] as Priority[]).map(pr=>({id:pr,label:`${pr} · ${PROJECT_PRIORITY_LABELS[pr]}`,icon:pr==='P3'?'ri-flag-line':'ri-flag-fill',color:PROJECT_PRIORITY_COLORS[pr],quickGroup:'优先级',checked:!props.itemRefs?.[task.id]?.priorityUnset && task.pr===pr,disabled,run:async()=>{await run(()=>actions.priority(task.id,pr),'priority')}})),
  ...statuses,
  ...extra.filter(item=>item.id==='complete'),
  ...extra.filter(item=>item.id==='add-child'),
  ...(!extra.some(item=>item.id==='add-child')?[{id:'add-child',label:'添加子任务',icon:'ri-node-tree',disabled:disabled||abandoned||!!data.taskConflicts[ref.taskId],run:()=>edit(task,'child')}]:[]),
  {id:'chat',label:'分享到聊天',icon:'ri-chat-forward-line',run:()=>{chatSource.value={kind:'task',id:ref.taskId,subId:ref.subId}}},
  {id:'abandon',label:abandoned?'重新开始':'放弃',icon:abandoned?'ri-restart-line':'ri-close-circle-line',disabled:disabled||note||task.status==='已完成',run:()=>abandoned?menuAction('restore'):dialog('abandon')},
  ...extra.filter(item=>item.id==='link-document'||item.id==='archive-document'),
  {id:'convert',label:note?'转换为任务':'转换为笔记',icon:note?'ri-checkbox-line':'ri-sticky-note-line',disabled:disabled||hasChildren||abandoned,run:()=>note?menuAction('task'):dialog('note')},
  {id:'link',label:'复制链接',icon:'ri-link',separatorBefore:true,run:()=>copyText(shareUrl(ref.taskId,ref.subId),'任务链接已复制')},
  ...extra.filter(item=>!['complete','add-child','link-document','archive-document'].includes(item.id)),
  ...(!extra.some(item=>item.id==='delete')?[{id:'delete',label:ref.subId?'删除子任务':'删除任务',icon:'ri-delete-bin-line',danger:true,separatorBefore:true,disabled,run:()=>dialog('delete')}]:[]),
 ]
 for(const item of items) if(note && ['today','tomorrow','week','date','clear-date','P0','P1','P2','P3','add-child','focus'].includes(item.id))item.disabled=true
 return menu.value?.openAt(event,`任务：${task.title||'未命名任务'}`,items,event.type==='click'?event.currentTarget as HTMLElement:undefined)
}
function edit(task:Task,field:'date'|'child') {
 if(saving.value||actions.busy(task.id))return
 const {taskId,subId}=actions.source(task.id)
 if(field==='child'&&(task.workItemType==='note'||task.status==='已放弃'||data.taskConflicts[taskId]))return
 target.value=task;source.value={taskId,subId}
 if(field==='child')quick.value={...source.value,mode:field}
 else dialog(field)
}
defineExpose({openAt,close,edit})
</script>
<template>
 <ChatShareDialog v-if="chatSource" :source="chatSource" @close="chatSource = undefined" />
 <ContextActionMenu ref="menu" />
 <TaskQuickActionDialog v-if="quick" v-bind="quick" @close="quick=undefined" />
 <SettingsDialogShell v-if="mode" :title="({date:'选择日期',delete:'删除任务',abandon:'放弃任务',note:'转换为笔记',error:'操作尚未完成'})[mode]" width="440px" height="320px" :close-disabled="saving" @close="mode=''">
  <form :id="formId" class="task-menu-form" @submit.prevent="apply">
   <label v-if="mode==='date'">截止日期<input v-model="date" type="date" :disabled="saving" /></label>
   <div v-if="mode==='delete'">确定删除「{{target?.title}}」？<p>{{source.subId?'下级子任务会保留并上移一级。':'内嵌子事项会一并删除，独立子任务会保留并移回顶层。'}}</p></div>
   <p v-if="mode==='abandon'">放弃「{{target?.title}}」及其未完成子任务？之后可在“已放弃”中重新开始。</p>
   <p v-if="mode==='note'">转换后保留在当前清单，不再作为待办参与日期视图和四象限。内容与附件保留，也可以转换回任务。</p>
   <p v-if="error" role="alert">{{error}}</p>
  </form>
  <template #footer><div class="task-menu-footer"><WaoButton type="button" :disabled="saving" @click="mode=''">关闭</WaoButton><WaoButton v-if="error" type="button" @click="mode='';ui.openTask(source.taskId)">查看保存问题</WaoButton><WaoButton v-if="mode!=='error'" type="submit" :form="formId" :variant="mode==='delete'?'danger':'primary'" :loading="saving">{{mode==='delete'?(error?'重试删除':'确认删除'):'确定'}}</WaoButton></div></template>
 </SettingsDialogShell>
</template>
<style scoped>
.task-menu-form {padding:var(--wao-space-3);font:400 var(--wao-font-body)/1.7 var(--wao-font);}
label {display:flex;flex-direction:column;gap:var(--wao-space-1);}
input {width:100%;min-width:0;box-sizing:border-box;min-height:var(--wao-control-height);padding:var(--wao-space-1);font:inherit;color:var(--wao-text);border:1px solid var(--wao-line-control);border-radius:var(--wao-radius-control);background:var(--wao-bg-card);}
p {color:var(--wao-danger-strong);overflow-wrap:anywhere;}.task-menu-footer {display:flex;flex-wrap:wrap;justify-content:flex-end;gap:var(--wao-space-1);}
</style>
