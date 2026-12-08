<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import TodoAppearance from '@/components/todo/TodoAppearance.vue'
import { useMemberPreference } from '@/composables/memberPreference'
import { decodeTodoPalette } from '@/utils/todoAppearance'
import '@/styles/todo-palettes.css'
const appearance = useMemberPreference('todo-palette-v1', decodeTodoPalette, value => value)
const palette = computed({ get: () => appearance.value.value, set: value => { void appearance.set(value) } })
import TodoFolderNavigation from '@/components/todo/TodoFolderNavigation.vue'
import TaskBatchActions from '@/components/task/TaskBatchActions.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import { emptyCapture, capturePayload, type CaptureFields } from '@/utils/taskCapture'
import { searchProjectTasks } from '@/utils/projectTaskSearch'
import { useTodoTaskMove } from '@/composables/todoTaskMove'
import { useTodoSidebarDrop } from '@/composables/todoSidebarDrop'
import { useTaskOrderStore } from '@/stores/taskOrder'
import { useTaskViewMemory } from '@/composables/taskViewMemory'
import { useTodoViewPreferences } from '@/composables/todoViewPreferences'
import { useRoute, useRouter } from 'vue-router'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { useTaskLabelsStore } from '@/stores/taskLabels'
import { useSmartListVisibility } from '@/stores/smartListVisibility'
import { projectWorkItems } from '@/utils/projectWorkItems'
import { matchesTaskDate, type TaskDateFilter } from '@/utils/taskWorkspaceFilter'
import { isTaskFinished } from '@/utils/projectCompletion'
import { personalWorkItems } from '@/utils/personalWorkItems'
import ProjectChecklistView from '@/components/task/ProjectChecklistView.vue'
import TaskQuadrantView from '@/components/task/TaskQuadrantView.vue'
import TaskTemplatePicker from '@/components/task/TaskTemplatePicker.vue'
import TaskNlCommandDialog from '@/components/task/TaskNlCommandDialog.vue'
import TaskNlQueueMenu from '@/components/task/TaskNlQueueMenu.vue'
import TodoDayView from '@/components/todo/TodoDayView.vue'
import ContextActionMenu from '@/components/ui/ContextActionMenu.vue'
import TaskListDialog from '@/components/todo/TaskListDialog.vue'
import ProjectSettingsModal from '@/components/overlays/ProjectSettingsModal.vue'
import type { TaskNlJobResult } from '@/api/taskNl'
import type { Project } from '@/types'
import { useTaskNlQueueStore } from '@/stores/taskNlQueue'
import TodoListHeader from '@/components/todo/TodoListHeader.vue'
import OverdueRescheduleDialog from '@/components/todo/OverdueRescheduleDialog.vue'
import { toast } from '@/composables/toast'
import { TODO_VIEWS, type TodoLayout, type TodoViewSettings } from '@/utils/todoViewSettings'
const batchMode=ref(false), batchSelected=ref<string[]>([])
const batchToolsOpen=ref(false)
watch(batchMode,()=>{batchToolsOpen.value=false})
function toggleBatch(id:string){batchSelected.value=batchSelected.value.includes(id)?batchSelected.value.filter(v=>v!==id):[...batchSelected.value,id]}
const reschedule = ref(false)
const templatePicker = ref(false)
const aiCreateOpen = ref(false)
const aiCreateInitialInstruction = ref('')
const aiReviewJob = ref<TaskNlJobResult | null>(null)
const aiRetryUpdateJob = ref<TaskNlJobResult | null>(null)
const aiRetryUpdateInstruction = ref('')
const data = useDataStore(), session = useSessionStore(), labels = useTaskLabelsStore(), route = useRoute(), router = useRouter()
const taskNlQueue = useTaskNlQueueStore()
const listVisibility = useSmartListVisibility()
const memory = useTaskViewMemory('todo', () => ({ navigationCollapsed: typeof window !== 'undefined' && window.innerWidth <= 600, selection: 'all' }))
const routeLayout = ref<TodoLayout>()
const selection = computed({
 get:()=>memory.value.selection === 'legacy' ? 'all' : memory.value.selection,
 set:value=>{
  if(value!==memory.value.selection)routeLayout.value=undefined
  memory.value.selection=value
  if(route.query.list || route.query.layout || route.query.scope || route.query.date) {
   // 从日期链接离开回顾后，地址也要指向新选择；刷新和历史导航不能再打开旧日期。
   void router.replace({query:{...route.query,layout:undefined,date:value==='review' ? route.query.date : undefined,
    list:value.startsWith('project:') ? value.slice(8) : undefined,
    scope:value==='review' || value.startsWith('project:') ? undefined : value}})
  }
 },
})
const navigationCollapsed = computed({get:()=>!!memory.value.navigationCollapsed,set:v=>{memory.value.navigationCollapsed=v}})
const { view, display, ready: preferencesReady, changeView, changeDisplay, error: preferenceError, retry: retryPreferences } = useTodoViewPreferences(selection)
watch(() => route.query.layout, value => { routeLayout.value = value === 'table' ? 'list' : TODO_VIEWS.find(item => item.id === value)?.id }, { immediate:true })
const layout = computed(() => {
 const mode = routeLayout.value ?? view.value.layout
 return selection.value === 'abandoned' && mode === 'quadrant' ? 'list' : mode
})
const activeView = computed(() => ({ ...view.value, layout: layout.value }))
function updateView(patch: Partial<TodoViewSettings>) {
 if (patch.layout) {
  routeLayout.value = undefined
  if (route.query.layout) void router.replace({query:{...route.query,layout:undefined}})
 }
 changeView(patch)
}
const scopeMemory = useTaskViewMemory(() => `todo:${selection.value}`, () => ({collapsed:[] as string[]}))
const query = ref('')
const completedOnly = ref(false)
watch([selection, () => session.userId], () => { query.value=''; completedOnly.value=false })
const showingCompleted = computed(() => selection.value==='completed' || completedOnly.value)
const collapsed = computed({get:()=>scopeMemory.value.collapsed,set:v=>{scopeMemory.value.collapsed=v}})
const listDialog = ref(false), editingList = ref<Project>(), settingsList = ref<Project>()
const listMenu = ref<InstanceType<typeof ContextActionMenu>>()
function openListMenu(project: Project, event: MouseEvent) {
 void listMenu.value?.openAt(event, project.name, [
  {id:'rename',label:'重命名清单',run:()=>editList(project)},
  {id:'settings',label:'清单设置',run:()=>{settingsList.value=project}},
 ], event.currentTarget as HTMLElement)
}
function editList(project?: Project) { editingList.value = project; listDialog.value = true }
function listSaved(id: string) { listDialog.value = false; selection.value = 'project:' + id }
watch(() => route.query.list, id => { if (typeof id === 'string' && id) memory.value.selection = 'project:' + id }, { immediate:true })
const selectedDay = ref(data.today)
const nav = [{id:'all',name:'所有',icon:'ri-inbox-line'},{id:'today',name:'今天',icon:'ri-sun-line'},{id:'tomorrow',name:'明天',icon:'ri-sun-foggy-line'},{id:'week',name:'最近 7 天',icon:'ri-calendar-2-line'},{id:'inbox',name:'收集箱',icon:'ri-inbox-archive-line'}]
watch(() => route.query.scope, value => { if(!route.query.list && typeof value==='string' && (nav.some(item=>item.id===value) || ['completed','abandoned'].includes(value) || value.startsWith('tag:'))) memory.value.selection=value }, { immediate:true })
watch(() => labels.identity, () => { void labels.load() }, { immediate:true })
watch(() => route.query.date, date => { if(typeof date==='string' && /^\d{4}-\d{2}-\d{2}$/.test(date)) { selectedDay.value=date; memory.value.selection='review' } }, {immediate:true})
const order = useTaskOrderStore()
const orderScope = computed(() => selection.value.startsWith('project:') ? selection.value : `todo:${selection.value}`)
watch([orderScope, () => session.userId], () => { void order.load(orderScope.value) }, { immediate:true })
const projection = computed(() => {
 const result = projectWorkItems(data.tasks)
 return { ...result, items: order.sort(orderScope.value, result.items, task => task.id) }
})
const moving = useTodoTaskMove(() => projection.value, () => orderScope.value)
const { hovered: sidebarTarget, clear: clearSidebarDrag, start: startSidebarDrag, over: overSidebar, leave: leaveSidebar, drop: dropOnSidebar } = useTodoSidebarDrop(() => projection.value.refs)
watch([selection, layout, navigationCollapsed, batchMode], clearSidebarDrag, { flush: 'sync' })
async function move(source:string,target:string|null,side:'before'|'inside'|'after') {
 await moving.move(source,target,side)
 if (!moving.error.value && target) collapsed.value=collapsed.value.filter(id=>id!==target)
}
// 共享权限决定能否打开项目，个人工作台另按归属收敛，避免将可见任务当成本人待办。
const personal = computed(()=>personalWorkItems(projection.value.items, projection.value.refs, session.userId))
const isSmartList = computed(() => ['all','today','tomorrow','week'].includes(selection.value))
const contextItems = computed(() => isSmartList.value ? projection.value.items.filter(task => listVisibility.isVisible(task.project)) : projection.value.items)
const scope = computed(()=>selection.value.startsWith('project:') ? projection.value.items.filter(t=>t.project===selection.value.slice(8)) : isSmartList.value ? personal.value.filter(task=>listVisibility.isVisible(task.project)) : personal.value)
const hiddenPendingProjects = computed(() => {
 const ids = new Set(personal.value.filter(task => task.project && !listVisibility.isVisible(task.project)
   && ['saving','error'].includes(data.taskSaveState(projection.value.refs[task.id]?.taskId ?? task.id))).map(task => task.project))
 return [...ids].map(id => ({ id, name: data.projectById(id)?.name ?? '当前清单' }))
})
const visibleTags = computed(()=>[...new Set(personal.value.flatMap(task=>tagsFor(task.id)))].sort((a,b)=>a.localeCompare(b,'zh-CN')))
const tagsFor = (id:string) => { const ref=projection.value.refs[id]; return labels.get(ref?.taskId ?? id,ref?.subId).tags }
watch(selection,()=>{batchSelected.value=[];batchMode.value=false})
watch(()=>labels.identity,()=>{batchSelected.value=[];batchMode.value=false})
const filtered = computed(() => scope.value.filter(task => {
 if(selection.value==='abandoned') return task.status==='已放弃'
 if(task.status==='已放弃') return false
 if(task.workItemType==='note' && (['timeline','quadrant'].includes(layout.value)||['today','tomorrow','week','completed'].includes(selection.value)))return false
 if(showingCompleted.value && !isTaskFinished(task)) return false
 const sourceId=projection.value.refs[task.id]?.taskId??task.id
 if(!showingCompleted.value && !view.value.showDone && !query.value.trim() && isTaskFinished(task) && !['saving','error'].includes(data.taskSaveState(sourceId))) return false
 if(selection.value==='inbox' && task.project) return false
 if(selection.value.startsWith('project:') && task.project!==selection.value.slice(8)) return false
 if(selection.value.startsWith('tag:') && !tagsFor(task.id).includes(selection.value.slice(4))) return false
 if(['today','tomorrow','week'].includes(selection.value) && !matchesTaskDate(task,selection.value as TaskDateFilter,data.today)) return false
 return true
}))
const searched = computed(()=>query.value.trim() ? searchProjectTasks(filtered.value,query.value).map(hit=>hit.task) : filtered.value)
const heading = computed(() => nav.find(x=>x.id===selection.value)?.name ?? (selection.value.startsWith('project:') ? data.projects.find(p=>p.id===selection.value.slice(8))?.name : selection.value.startsWith('tag:') ? '# '+selection.value.slice(4) : ({completed:'已完成',abandoned:'已放弃',review:'每日回顾',legacy:'所有'} as Record<string,string>)[selection.value]) ?? '任务')
const destinationProject = computed(() => selection.value.startsWith('project:') ? data.projectById(selection.value.slice(8)) : undefined)
const destinationName = computed(() => destinationProject.value?.name ?? (selection.value.startsWith('project:') ? '当前清单' : '收集箱'))
const showDone = computed(() => showingCompleted.value || view.value.showDone || !!query.value.trim())
const quickFields = ref<CaptureFields>(emptyCapture())
watch(destinationProject, p => { if (!quick.value.trim()) quickFields.value.project=p?.id??'' })
const quickSaved=ref(false)
const quick = ref(''), quickError = ref(''), creating = ref(false), quickId = ref('')
const draftKey = computed(() => `wao-todo-quick:${labels.identity}`)
let quickGeneration = 0
onBeforeUnmount(()=>{quickGeneration++})
watch(draftKey,()=>{ quickGeneration++; creating.value=false; quickError.value=''; try { const v=JSON.parse(localStorage.getItem(draftKey.value)||'null'); quick.value=v?.title||'';quickId.value=v?.id||'';quickSaved.value=!!v?.saved;quickFields.value={...emptyCapture(destinationProject.value?.id),...v?.fields} } catch { quickError.value='无法读取新任务草稿' } },{immediate:true,flush:'sync'})
function protect() { try { quickId.value ||= crypto.randomUUID().replace(/-/g,''); localStorage.setItem(draftKey.value,JSON.stringify({title:quick.value,id:quickId.value,fields:quickFields.value,saved:quickSaved.value})) } catch { quickError.value='无法保护草稿，请保持页面直到保存成功' } }
watch(quickFields, protect, {deep:true})
async function add() {
 if(!quick.value.trim() || creating.value) return
 if(selection.value.startsWith('project:') && !destinationProject.value) { quickError.value='当前清单暂不可用，请重新选择或存入收集箱'; return }
 creating.value=true;quickError.value='';protect()
 const retryingLabels=quickSaved.value
 const identity=labels.identity, key=draftKey.value, attempt=quickGeneration
 const active=()=>identity===labels.identity && attempt===quickGeneration
 try {
  const payload={...capturePayload(quickFields.value),desc:'',title:quick.value.trim(),owner:session.userId}
  if(payload.project && !data.projectById(payload.project)) throw new Error('所选清单暂不可用')
  const existing=data.taskById(quickId.value)
  if(!quickSaved.value && existing && !data.taskConflicts[existing.id]) data.patchTask(existing.id,payload)
  const result=quickSaved.value ? {task:{id:quickId.value},persisted:true} : existing ? (await data.flushTask(existing.id), {task:existing,persisted:data.taskSaveState(existing.id)==='saved'}) : await data.addTask(payload,quickId.value)
  if(!result.persisted) throw new Error('任务未保存，请重试')
  if(!active()) return
  quickSaved.value=true;protect()
  const tags=[...new Set(quickFields.value.tags.split(/[,，]/).map(t=>t.trim()).filter(Boolean))]
  if(tags.length || retryingLabels) { if(!labels.ready) await labels.load(); if(!active())return; if(!labels.ready) throw new Error('任务已保存，标签读取失败，请重试'); await labels.save({...labels.get(result.task.id),tags}); if(!active())return }
  localStorage.removeItem(key)
  if(active()){ quick.value='';quickId.value='';quickSaved.value=false;quickFields.value=emptyCapture(destinationProject.value?.id) }
 } catch(e:any) { if(active()) quickError.value=e.message||'任务未保存，请重试' }
 finally { if(active()) creating.value=false }
}
function toggle(id:string) { collapsed.value=collapsed.value.includes(id)?collapsed.value.filter(x=>x!==id):[...collapsed.value,id] }
function openAiCreate(initial = '') {
 aiCreateInitialInstruction.value = initial
 aiCreateOpen.value = true
}
function onAiSubmitted() {
 aiCreateOpen.value = false
 aiCreateInitialInstruction.value = ''
 toast('已保存，AI 正在后台处理', 'ri-sparkling-2-line')
}
function onResolveNlConflict(job: TaskNlJobResult) {
 aiReviewJob.value = job
}
function onRetryNlJob(job: TaskNlJobResult) {
 const text = taskNlQueue.retryInstruction(job)
 if (job.mode === 'CREATE') {
  openAiCreate(text)
  return
 }
 aiRetryUpdateInstruction.value = text
 aiRetryUpdateJob.value = job
}
</script>
<template>
 <div :data-todo-palette="palette" class="task-workspace" :class="{'navigation-collapsed':navigationCollapsed,'bounded-workspace':selection!=='review','matrix-workspace':layout==='quadrant' && selection!=='review'}" @dragend="clearSidebarDrag">
  <nav v-show="!navigationCollapsed" id="todo-navigation" class="task-navigation" aria-label="任务导航" @dragover="overSidebar" @dragleave="leaveSidebar" @drop="dropOnSidebar">
   <button v-for="item in nav" :key="item.id" :data-todo-drop="item.id==='inbox' ? item.id : undefined" :class="{active:selection===item.id,'task-drop-target':item.id===sidebarTarget}" @click="selection=item.id"><i :class="item.icon" aria-hidden="true"></i>{{ item.name }}</button>
   <TodoFolderNavigation :projects="data.projects" :selection="selection" :drop-target="sidebarTarget" @select="selection=$event" @menu="openListMenu" @create="editList()" />
   <p>标签</p><button v-for="tag in visibleTags" :key="tag" :data-todo-drop="'tag:'+tag" :class="{active:selection==='tag:'+tag,'task-drop-target':sidebarTarget==='tag:'+tag}" @click="selection='tag:'+tag"><i class="ri-price-tag-3-line" aria-hidden="true"></i>{{ tag }}</button>
   <small v-if="labels.error" role="alert">{{ labels.error }}<button @click="labels.load()">重试</button></small>
   <div class="nav-footer"><button :class="{active:selection==='abandoned'}" @click="selection='abandoned'"><i class="ri-close-circle-line"></i>已放弃</button><button :class="{active:selection==='completed'}" @click="selection='completed'"><i class="ri-checkbox-circle-line"></i>已完成</button><button :class="{active:selection==='review'}" @click="selection='review'"><i class="ri-history-line"></i>每日回顾</button></div>
  </nav>
  <main class="workspace-main">
   <button v-if="selection==='review'" :aria-expanded="!navigationCollapsed" aria-controls="todo-navigation" @click="navigationCollapsed=!navigationCollapsed">{{navigationCollapsed ? '展开待办导航' : '收起待办导航'}}</button>
   <TodoDayView v-if="selection==='review'" v-model:date="selectedDay" @all="selection='all'" />
   <template v-else>
    <TodoListHeader :saved="quickSaved" :batch-mode="batchMode" @batch="batchMode=!batchMode;batchSelected=[]" v-model:query="query" v-model:completed="completedOnly" v-if="layout==='quadrant' || data.taskLoadState==='error'" v-model:quick="quick" :view="activeView" :display="display" :sync-error="preferenceError" :preferences-ready="preferencesReady" :destination="destinationName" :heading="heading" :count="searched.length" :selection="selection" :navigation-collapsed="navigationCollapsed" :creating="creating" :error="quickError" @view="updateView" @display="changeDisplay" @retry="retryPreferences" @navigation="navigationCollapsed=!navigationCollapsed" @add="add" @templates="templatePicker=true" @ai-create="openAiCreate()" @protect="protect"><template #appearance><TodoAppearance v-model="palette" :ready="appearance.loaded.value" :error="appearance.error.value" @retry="appearance.retry()" /></template><template #ai-queue><TaskNlQueueMenu @resolve-conflict="onResolveNlConflict" @retry="onRetryNlJob" /></template></TodoListHeader>
    <p v-if="preferenceError" class="move-error" role="status">{{preferenceError}} <button @click="retryPreferences()">重试同步视图</button></p>
    <p v-if="isSmartList && listVisibility.error" class="move-error" role="status">{{listVisibility.error}} <button @click="listVisibility.retry()">重新读取</button></p>
    <p v-if="isSmartList && hiddenPendingProjects.length" class="move-error" role="status">已隐藏的清单中有任务正在保存或保存失败：<button v-for="project in hiddenPendingProjects" :key="project.id" @click="selection='project:'+project.id">打开{{project.name}}</button></p>
    <p v-if="isSmartList && !listVisibility.ready" role="status">正在读取智能清单显示设置…</p>
    <p v-if="moving.error.value || order.state(orderScope).error || order.state(orderScope).dirty" class="move-error" role="alert">{{moving.error.value || order.state(orderScope).error || '顺序尚未保存'}}<button v-if="order.state(orderScope).error || order.state(orderScope).dirty" @click="order.retry(orderScope)">重试保存顺序</button></p>
    <p v-if="data.taskLoadState==='error'" role="alert">任务读取失败<button @click="data.hydrate()">重试</button></p>
    <ProjectChecklistView :palette="palette" :allow-sidebar-drop="!navigationCollapsed" @sidebar-drag="startSidebarDrag" :selection-mode="batchMode" :selected-ids="batchSelected" @select="toggleBatch" :hide-list-name="!!destinationProject" hide-groups keep-scope-on-child-add :group-overdue="selection==='today'" v-else-if="layout!=='quadrant' && (!isSmartList || listVisibility.ready)" :key="selection" :state-key="`todo:${selection}:list`" :busy="moving.busy.value" @move="move" :items="filtered" :show-abandoned="selection==='abandoned'" :context-items="contextItems" :item-refs="projection.refs" :show-done="showDone" :collapsed="collapsed" :todo-view="activeView" :todo-display="display" :todo-tags="tagsFor" :query="query" @toggle="toggle" @reveal="selection='all'">
     <template #list-header><TodoListHeader :saved="quickSaved" :batch-mode="batchMode" @batch="batchMode=!batchMode;batchSelected=[]" v-model:query="query" v-model:completed="completedOnly" v-model:quick="quick" :view="activeView" :display="display" :sync-error="preferenceError" :preferences-ready="preferencesReady" :destination="destinationName" :heading="heading" :count="searched.length" :selection="selection" :navigation-collapsed="navigationCollapsed" :creating="creating" :error="quickError" @view="updateView" @display="changeDisplay" @retry="retryPreferences" @navigation="navigationCollapsed=!navigationCollapsed" @add="add" @templates="templatePicker=true" @ai-create="openAiCreate()" @protect="protect"><template #appearance><TodoAppearance v-model="palette" :ready="appearance.loaded.value" :error="appearance.error.value" @retry="appearance.retry()" /></template><template #ai-queue><TaskNlQueueMenu @resolve-conflict="onResolveNlConflict" @retry="onRetryNlJob" /></template></TodoListHeader></template>
     <template #section-action="{section}"><button v-if="selection==='today' && section.id==='overdue'" class="reschedule-button" @click="reschedule=true">顺延</button></template>
    </ProjectChecklistView>
    <TaskQuadrantView :searching="!!query.trim()" :oldest-follow-up-first="activeView.sort==='followUp'" :allow-sidebar-drop="!navigationCollapsed" @sidebar-drag="startSidebarDrag" :add-project-id="destinationProject?.id ?? ''" :hide-list-name="!!destinationProject" :selected-ids="batchSelected" :selection-mode="batchMode" @select="toggleBatch" v-else-if="layout==='quadrant' && (!isSmartList || listVisibility.ready)" :key="selection" :state-key="`todo:${selection}:quadrant`" :tasks="searched" :tag-options="[...new Set(scope.flatMap(task=>tagsFor(task.id)))]" :context-tasks="contextItems" :item-refs="projection.refs" :show-done="showDone" />
   </template>
  </main>
  <Teleport to="body">
   <section v-if="batchMode" id="todo-batch-toolbar" class="batch-toolbar" aria-label="批量操作">
    <span class="batch-count" role="status">已选择 {{batchSelected.length}} 项</span>
    <WaoButton class="batch-expand" variant="ghost" :aria-expanded="batchToolsOpen" aria-controls="todo-batch-tools" @click="batchToolsOpen=!batchToolsOpen">
     批量操作 <i :class="batchToolsOpen?'ri-arrow-down-s-line':'ri-arrow-up-s-line'" aria-hidden="true" />
    </WaoButton>
    <div id="todo-batch-tools" class="batch-tools" :class="{'is-open':batchToolsOpen}">
     <div class="batch-selection">
      <WaoButton variant="ghost" :disabled="!searched.length" @click="batchSelected=searched.map(t=>t.id)">全选当前结果</WaoButton>
      <WaoButton variant="ghost" :disabled="!batchSelected.length" @click="batchSelected=[]">取消选择</WaoButton>
     </div>
     <TaskBatchActions v-model:selected-ids="batchSelected" :items="projection.items" :item-refs="projection.refs" />
    </div>
   </section>
  </Teleport>
  <OverdueRescheduleDialog v-if="reschedule" :items="searched" :item-refs="projection.refs" @close="reschedule=false" @saved="reschedule=false;toast(`已处理 ${$event} 项逾期任务`,'ri-check-line')" />
  <TaskTemplatePicker v-if="templatePicker" :project-id="destinationProject?.id ?? ''" :destination="destinationName" :invalid-destination="selection.startsWith('project:') && !destinationProject" @close="templatePicker=false" />
  <TaskNlCommandDialog v-if="aiCreateOpen" mode="CREATE" :default-project-id="destinationProject?.id ?? ''" :default-project-name="destinationName" :initial-instruction="aiCreateInitialInstruction" @close="aiCreateOpen=false; aiCreateInitialInstruction=''" @submitted="onAiSubmitted" />
  <TaskNlCommandDialog v-if="aiReviewJob" mode="UPDATE" :review-job="aiReviewJob" @close="aiReviewJob=null" @applied="aiReviewJob=null; toast('已按 AI 建议更新任务', 'ri-sparkling-2-line')" />
  <TaskNlCommandDialog v-if="aiRetryUpdateJob" mode="UPDATE" :task-id="aiRetryUpdateJob.taskId ?? ''" :sub-id="aiRetryUpdateJob.subId ?? ''" :initial-instruction="aiRetryUpdateInstruction" @close="aiRetryUpdateJob=null; aiRetryUpdateInstruction=''" @submitted="aiRetryUpdateJob=null; aiRetryUpdateInstruction=''; toast('已重新提交，AI 正在后台处理', 'ri-sparkling-2-line')" />
  <ContextActionMenu ref="listMenu" />
  <TaskListDialog v-if="listDialog" :project="editingList" @close="listDialog=false" @saved="listSaved" />
  <ProjectSettingsModal v-if="settingsList" :project="settingsList" @close="settingsList=undefined" @deleted="settingsList=undefined;selection='all'" />
 </div>
</template>
<style scoped>
.reschedule-button { color:var(--wao-primary-text); padding:var(--wao-space-1); margin-left:auto; }
.task-workspace.navigation-collapsed {grid-template-columns:minmax(0,1fr);}
.navigation-toggle {display:inline-flex;align-items:center;justify-content:center;min-width:var(--wao-control-height);min-height:var(--wao-control-height);color:var(--wao-text-3);}

.list-heading,.list-entry { display:flex; align-items:center; gap:var(--wao-space-1); }
.list-heading { justify-content:space-between; margin-top:var(--wao-space-2); padding-inline:var(--wao-space-1); min-height:var(--wao-control-height); }
.task-navigation .list-heading p { margin:0; }
.list-heading>button { display:inline-flex; align-items:center; justify-content:center; width:var(--wao-control-height); height:var(--wao-control-height); padding:0; }
.list-entry>button:first-child { display:flex; align-items:center; gap:var(--wao-space-1); flex:1; min-width:0; text-align:left; }
.list-entry>button:first-child span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.list-entry>button { min-height:38px; padding:var(--wao-space-1); }

.task-workspace { display:grid; grid-template-columns:210px minmax(0,1fr); min-height:calc(100dvh - 110px); color:var(--wao-text); font-family:var(--wao-font); font-size:var(--wao-font-body); }
.task-navigation { padding:var(--wao-space-2); border-right:1px solid var(--wao-line); overflow:auto; max-height:calc(100dvh - 110px); }
button { font:inherit; color:inherit; border:0; border-radius:var(--wao-radius-control); background:transparent; cursor:pointer; }
.task-navigation>button,.nav-footer>button { display:flex; gap:var(--wao-space-1); align-items:center; text-align:left; width:100%; min-height:38px; padding:var(--wao-space-1); overflow-wrap:anywhere; }
.task-navigation p { color:var(--wao-text-3); font-size:var(--wao-font-caption); margin:var(--wao-space-3) var(--wao-space-1) var(--wao-space-1); }
button:hover { background:var(--wao-bg-hover); }
.active,button[aria-pressed=true] { background:var(--wao-primary-soft); color:var(--wao-primary-text); }
.task-navigation > .task-drop-target,.task-navigation :deep(.task-drop-target > button:first-child) {
  outline:1px solid var(--wao-primary); outline-offset:-1px; background:var(--wao-primary-soft); color:var(--wao-primary-text);
}
.nav-footer { border-top:1px solid var(--wao-line); margin-top:var(--wao-space-2); padding-top:var(--wao-space-2); }
.workspace-main { min-width:0; padding:var(--wao-space-3); }
.batch-toolbar {
 position:fixed; z-index:90; left:50%; bottom:calc(var(--wao-space-1) + env(safe-area-inset-bottom)); transform:translateX(-50%);
 width:max-content; max-width:calc(100% - var(--wao-space-2)); padding:var(--wao-space-1);
 border:1px solid var(--wao-line-control); border-radius:var(--wao-radius-card); background:var(--wao-bg-card); box-shadow:var(--wao-shadow-pop);
 color:var(--wao-text); font:400 var(--wao-font-body)/1.5 var(--wao-font);
}
.batch-toolbar,.batch-tools,.batch-selection { display:flex; align-items:center; justify-content:center; flex-wrap:wrap; gap:var(--wao-space-1); }
.batch-count { white-space:nowrap; }
.batch-toolbar .batch-expand { display:none; }
.batch-toolbar :deep(.wao-button) { padding-inline:var(--wao-space-1); white-space:nowrap; }
.batch-toolbar :deep(.wao-button:disabled) { opacity:.5; cursor:default; }
.batch-toolbar :deep(.batch-actions) { justify-content:center; }
@media (max-width:760px) {
 .batch-toolbar { bottom:calc(54px + var(--wao-space-1) + env(safe-area-inset-bottom)); width:calc(100% - var(--wao-space-2)); justify-content:space-between; padding-block:0; }
 .batch-toolbar .batch-expand { display:inline-flex; }
 .batch-tools {
  display:none; position:absolute; inset-inline:0; bottom:calc(100% + var(--wao-space-1)); max-height:40dvh; overflow:auto;
  padding:var(--wao-space-1); border:1px solid var(--wao-line-control); border-radius:var(--wao-radius-card);
  background:var(--wao-bg-card); box-shadow:var(--wao-shadow-pop);
 }
 .batch-tools.is-open { display:flex; }
}
header { display:flex; flex-wrap:wrap; align-items:center; gap:var(--wao-space-1); margin-bottom:var(--wao-space-2); }
h1 { margin:0; font-size: var(--wao-font-title);  font-weight: var(--wao-weight-heading); line-height: var(--wao-line-heading);}
.count { color:var(--wao-text-3); }
.layout-switch { display:flex; flex-wrap:wrap; gap:var(--wao-space-1); flex-shrink:0; max-width:100%; }
.layout-switch button,.workspace-tools button { padding:var(--wao-space-1); }
.workspace-tools { display:flex; gap:var(--wao-space-1); margin-left:auto; min-width:0; }
input { min-width:0; color:var(--wao-text); background:var(--wao-bg-sub); font:inherit; padding:var(--wao-space-1); border:1px solid var(--wao-line-control); border-radius:var(--wao-radius-control); }
.workspace-tools input { width:200px; max-width:100%; }
.quick-add { display:flex; align-items:center; gap:var(--wao-space-1); background:var(--wao-bg-sub); border-radius:var(--wao-radius-control); margin-bottom:var(--wao-space-2); padding:0 var(--wao-space-1); }
.quick-add input { border:0; background:transparent; flex:1; }
.quick-add button { color:var(--wao-primary-text); }
button:focus-visible,input:focus-visible { outline:2px solid var(--wao-primary); outline-offset:2px; }
.bounded-workspace { flex:1; width:100%; min-height:0; overflow:hidden; }
.bounded-workspace .workspace-main { display:flex; flex-direction:column; min-height:0; overflow:hidden; }
.bounded-workspace .workspace-main>header,.bounded-workspace .quick-add { flex-shrink:0; }
.bounded-workspace .task-navigation { min-height:0; max-height:none; }
.bounded-workspace :deep(.checklist-layout) { flex:1; min-height:0; overflow:hidden; align-items:stretch; grid-template-rows:minmax(0,1fr); }
.bounded-workspace :deep(.checklist-tasks),.bounded-workspace :deep(.checklist-detail) { min-height:0; max-height:none; overflow:auto; overscroll-behavior:contain; }
.bounded-workspace :deep(.checklist-detail) { position:static; }
.bounded-workspace :deep(.checklist-divider) { min-height:0; }
.bounded-workspace :deep(.checklist-layout.is-compact) { display:flex; flex-direction:column; overflow:auto; }
.bounded-workspace :deep(.is-compact .checklist-list-pane) { flex:0 0 auto; min-height:320px; height:50dvh; }
.bounded-workspace :deep(.is-compact .checklist-detail) { flex:1 0 320px; }
@container app-main (max-width:760px) { .bounded-workspace :deep(.checklist-layout) {display:flex;flex-direction:column;overflow:auto;} .bounded-workspace :deep(.checklist-list-pane) {flex:0 0 auto;min-height:320px;height:50dvh;} .bounded-workspace :deep(.checklist-detail) {flex:1 0 320px;} }
@container app-main (max-width:1000px) { .task-workspace { grid-template-columns:160px minmax(0,1fr); }.workspace-main {padding:var(--wao-space-2);} }
@container app-main (max-width:600px) { .task-workspace {display:block;} .task-navigation {max-height:200px; border-right:0;border-bottom:1px solid var(--wao-line);} header {flex-wrap:wrap;} .workspace-tools {margin-left:0;flex:1;} .workspace-tools input {width:140px;} .workspace-tools button {display:none;} .layout-switch {margin-left:auto;} .bounded-workspace {display:flex;flex-direction:column;} .bounded-workspace .task-navigation {max-height:120px;flex-shrink:0;} .bounded-workspace .workspace-main {flex:1;}button {min-height:44px;} }
.bounded-workspace :deep(.checklist-layout.popup-detail) { display:grid; overflow:hidden; }
.bounded-workspace :deep(.popup-detail .checklist-list-pane) { height:auto; min-height:0; }
.bounded-workspace :deep(.checklist-layout.detail-collapsed) { display:grid; overflow:hidden; }
.bounded-workspace :deep(.detail-collapsed .checklist-list-pane) { height:auto; min-height:0; }
.bounded-workspace :deep(.detail-collapsed .checklist-tasks) { max-height:none; }
</style>
