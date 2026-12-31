<script setup lang="ts">
import { vScrollIndicator } from '@/utils/scrollbar'
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useIsMobile } from '@/composables/viewport'
import { useOverlayDismiss } from '@/composables/overlayDismiss'
import PaneResizeHandle from '@/components/ui/PaneResizeHandle.vue'
import type { ContextAction } from '@/types/contextAction'
import '@/styles/todo-palettes.css'
import TodoFolderNavigation from '@/components/todo/TodoFolderNavigation.vue'
import TaskNlCommandDialog from '@/components/task/TaskNlCommandDialog.vue'
import TaskNlQueueMenu from '@/components/task/TaskNlQueueMenu.vue'
import type { TaskNlJobResult } from '@/api/taskNl'
import { useTaskNlQueueStore } from '@/stores/taskNlQueue'
import TaskBatchActions from '@/components/task/TaskBatchActions.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import { emptyCapture, capturePayload, type CaptureFields } from '@/utils/taskCapture'
import { parseTodoQuickNlp, type TodoQuickNlpDismissed } from '@/utils/todoQuickNlp'
import { deadlineInfo } from '@/utils/taskDeadline'
import { useTodoUndoStore, type UndoBatchItem } from '@/stores/todoUndo'
import { taskDirectory, type DirectoryRow } from '@/utils/taskOrganization'
import { searchProjectTasks } from '@/utils/projectTaskSearch'
import { useTodoTaskMove } from '@/composables/todoTaskMove'
import { useTodoSidebarDrop } from '@/composables/todoSidebarDrop'
import { useTaskOrderStore } from '@/stores/taskOrder'
import { useTaskViewMemory } from '@/composables/taskViewMemory'
import { useTodoViewPreferences } from '@/composables/todoViewPreferences'
import { useRoute, useRouter } from 'vue-router'
import { withoutTaskLocation } from '@/utils/taskLocation'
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
import TodoDayView from '@/components/todo/TodoDayView.vue'
import ContextActionMenu from '@/components/ui/ContextActionMenu.vue'
import TaskLabelChip from '@/components/task/TaskLabelChip.vue'
import TodoSmartIcon from '@/components/todo/TodoSmartIcon.vue'
import TodoTagDialog from '@/components/todo/TodoTagDialog.vue'
import TodoUndoBar from '@/components/todo/TodoUndoBar.vue'
import TaskListDialog from '@/components/todo/TaskListDialog.vue'
import ProjectSettingsModal from '@/components/overlays/ProjectSettingsModal.vue'
import type { Project } from '@/types'
import TodoListHeader from '@/components/todo/TodoListHeader.vue'
import OverdueRescheduleDialog from '@/components/todo/OverdueRescheduleDialog.vue'
import { toast } from '@/composables/toast'
import { TODO_VIEWS, type TodoLayout, type TodoViewSettings } from '@/utils/todoViewSettings'
const batchMode=ref(false), batchSelected=ref<string[]>([])
const batchToolsOpen=ref(false)
watch(batchMode,()=>{batchToolsOpen.value=false})
watch(batchMode, (active, _, onCleanup) => {
 if (!active) return
 const onKeydown = (event: KeyboardEvent) => {
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229) return
  if (document.querySelector('[role="dialog"]')) return
  const target = event.target
  if (target instanceof Element && target.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"])')) return
  event.preventDefault()
  batchMode.value = false
  batchSelected.value = []
 }
 window.addEventListener('keydown', onKeydown)
 onCleanup(() => window.removeEventListener('keydown', onKeydown))
})
function toggleBatch(id:string){batchSelected.value=batchSelected.value.includes(id)?batchSelected.value.filter(v=>v!==id):[...batchSelected.value,id]}
function selectBatchRange(ids:string[]){
 if (!ids.length) return
 batchSelected.value = [...new Set([...batchSelected.value, ...ids])]
}
const OVERDUE_INSTANT_LIMIT = 10
const reschedule = ref(false)
const postponingOverdue = ref(false)
const todoUndo = useTodoUndoStore()
const templatePicker = ref(false)
const data = useDataStore(), session = useSessionStore(), labels = useTaskLabelsStore(), route = useRoute(), router = useRouter()
const navigationWidth = ref(210)
const navigationKey = computed(() => ['wao:todo-navigation-width', session.account?.accountId ?? '', session.userId].join(':'))
const queue = useTaskNlQueueStore()
const recoveryMenu = ref<InstanceType<typeof TaskNlQueueMenu>>()
const recoveryJob = ref<TaskNlJobResult>()
watch(navigationKey, () => { recoveryJob.value = undefined })
const folders = ref<InstanceType<typeof TodoFolderNavigation>>()
const listVisibility = useSmartListVisibility()
const memory = useTaskViewMemory('todo', () => ({ navigationCollapsed: typeof window !== 'undefined' && window.innerWidth <= 600, selection: 'all' }))
const isMobile = useIsMobile()
const mobileNavOpen = ref(false)
useOverlayDismiss(() => isMobile.value && mobileNavOpen.value, () => { mobileNavOpen.value = false })
watch(isMobile, () => { mobileNavOpen.value = false })
const routeLayout = ref<TodoLayout>()
const selection = computed({
 get:()=>memory.value.selection === 'legacy' ? 'all' : memory.value.selection,
 set:value=>{
  if(value!==memory.value.selection)routeLayout.value=undefined
  memory.value.selection=value
  mobileNavOpen.value=false
  if(route.query.task || route.query.list || route.query.layout || route.query.scope || route.query.date) {
   // 从日期链接离开回顾后，地址也要指向新选择；刷新和历史导航不能再打开旧日期。
   void router.replace({hash:route.hash,query:{...withoutTaskLocation(route.query),layout:undefined,date:value==='review' ? route.query.date : undefined,
    list:value.startsWith('project:') ? value.slice(8) : undefined,
    scope:value==='review' || value.startsWith('project:') ? undefined : value}})
  }
 },
})
const navigationCollapsed = computed({
 get:()=>isMobile.value ? !mobileNavOpen.value : !!memory.value.navigationCollapsed,
 set:v=>{
  if(isMobile.value) mobileNavOpen.value = !v
  else memory.value.navigationCollapsed = v
 },
})
const { view, layoutFor, display, ready: preferencesReady, changeView, changeDisplay, error: preferenceError, retry: retryPreferences } = useTodoViewPreferences(selection)
watch(() => route.query.layout, value => { routeLayout.value = value === 'table' ? 'list' : TODO_VIEWS.find(item => item.id === value)?.id }, { immediate:true })
const layout = computed(() => {
 const mode = routeLayout.value ?? view.value.layout
 return selection.value === 'abandoned' && mode === 'quadrant' ? 'list' : mode
})
const activeView = computed(() => ({ ...view.value, layout: layout.value }))
function updateView(patch: Partial<TodoViewSettings>) {
 if (patch.layout) {
  routeLayout.value = undefined
  if (route.query.task || route.query.layout) void router.replace({hash:route.hash,query:{...withoutTaskLocation(route.query),layout:undefined}})
 }
 changeView(patch)
}
const scopeMemory = useTaskViewMemory(() => `todo:${selection.value}`, () => ({collapsed:[] as string[]}))
const query = ref('')
watch([selection, () => session.userId], () => { query.value='' })
const showingCompleted = computed(() => selection.value==='completed')
const collapsed = computed({get:()=>scopeMemory.value.collapsed,set:v=>{scopeMemory.value.collapsed=v}})
const listDialog = ref(false), editingList = ref<Project>(), settingsList = ref<Project>()
const tagAction = ref<{ mode:'rename' | 'delete'; source:string }>()
function tagSaved(target:string | null, count:number) {
 const source = tagAction.value?.source
 tagAction.value = undefined
 if (!source) return
 if (selection.value === 'tag:' + source && !visibleTags.value.includes(source)) {
  selection.value = target && visibleTags.value.includes(target) ? 'tag:' + target : 'all'
 }
 if (count) toast((target ? '已重命名标签，更新了 ' : '已移除标签，更新了 ') + count + ' 项待办', 'ri-check-line')
 else toast('标签已发生变化，已刷新待办', 'ri-information-line')
}
const listMenu = ref<InstanceType<typeof ContextActionMenu>>()
function editList(project?: Project) { editingList.value = project; listDialog.value = true }
function listSaved(id: string) { listDialog.value = false; selection.value = 'project:' + id }
watch(() => route.query.list, id => { if (typeof id === 'string' && id) memory.value.selection = 'project:' + id }, { immediate:true })
const selectedDay = ref(data.today)
watch(() => data.today, (nextDay, prevDay) => {
 if (selectedDay.value === prevDay && !route.query.date) selectedDay.value = nextDay
})
const nav = [{id:'all',name:'所有'},{id:'today',name:'今天'},{id:'tomorrow',name:'明天'},{id:'week',name:'最近 7 天'},{id:'inbox',name:'收集箱'}]
watch(() => route.query.scope, value => { if(!route.query.list && typeof value==='string' && (nav.some(item=>item.id===value) || ['completed','abandoned'].includes(value) || value.startsWith('tag:') || value.startsWith('folder:'))) memory.value.selection=value }, { immediate:true })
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
const smartItems = computed(() => personal.value.filter(task => listVisibility.isVisible(task.project)))
const dateScopes = new Set(['today', 'tomorrow', 'week'])
const visibleNav = computed(() => nav.filter(item => !dateScopes.has(item.id) || (
 listVisibility.ready && smartItems.value.some(task =>
  !isTaskFinished(task) && matchesTaskDate(task, item.id as TaskDateFilter, data.today))
)))
const isFolder = computed(() => selection.value.startsWith('folder:'))
const activeFolder = computed(() => isFolder.value
 ? folders.value?.settings?.folders.find(folder => folder.id === selection.value.slice(7))
 : undefined)
watch([isFolder, activeFolder, () => folders.value?.loaded], ([selected, folder, loaded]) => {
 if (selected && loaded && !folder) selection.value = 'all'
})
const folderProjects = computed(() => {
 const folder = activeFolder.value
 const settings = folders.value?.settings
 if (!folder || !settings) return []
 return taskDirectory(data.projects, settings)
  .filter((row): row is Extract<DirectoryRow, { kind: 'project' }> => row.kind === 'project' && row.parent === folder.id)
  .map(row => row.item)
})
const folderItems = computed(() => {
 if (!folderProjects.value.length) return []
 const ids = new Set(folderProjects.value.map(project => project.id))
 return projection.value.items.filter(task => task.project && ids.has(task.project))
})
const contextItems = computed(() => {
 if (isFolder.value) return folderItems.value
 return isSmartList.value ? projection.value.items.filter(task => listVisibility.isVisible(task.project)) : projection.value.items
})
const scope = computed(() => {
 if (isFolder.value) return folderItems.value
 if (selection.value.startsWith('project:')) return projection.value.items.filter(task => task.project === selection.value.slice(8))
 return isSmartList.value ? smartItems.value : personal.value
})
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
 if(dateScopes.has(selection.value) && !matchesTaskDate(task,selection.value as TaskDateFilter,data.today)) return false
 return true
}))
const searched = computed(()=>query.value.trim() ? searchProjectTasks(filtered.value,query.value).map(hit=>hit.task) : filtered.value)
const heading = computed(() => activeFolder.value?.name ?? nav.find(x=>x.id===selection.value)?.name ?? (selection.value.startsWith('project:') ? data.projects.find(p=>p.id===selection.value.slice(8))?.name : selection.value.startsWith('tag:') ? '# '+selection.value.slice(4) : ({completed:'已完成',abandoned:'已放弃',review:'每日回顾',legacy:'所有'} as Record<string,string>)[selection.value]) ?? '任务')
const destinationProject = computed(() => {
 if (selection.value.startsWith('project:')) return data.projectById(selection.value.slice(8))
 if (isFolder.value) return folderProjects.value[0]
 return undefined
})
const hideListName = computed(() => selection.value === 'inbox' || (selection.value.startsWith('project:') && !!destinationProject.value))
const destinationName = computed(() => destinationProject.value?.name ?? (selection.value.startsWith('project:') ? '当前清单' : '收集箱'))
const showDone = computed(() => showingCompleted.value || view.value.showDone || !!query.value.trim())
const quickFields = ref<CaptureFields>(emptyCapture())
const quickSaved=ref(false)
const quick = ref(''), quickError = ref(''), creating = ref(false), quickId = ref('')
const quickNlpDismissed = ref<TodoQuickNlpDismissed>({})
const quickNlp = computed(() => parseTodoQuickNlp(quick.value, data.today, quickNlpDismissed.value))
watch(quick, value => {
 if (quickNlpDismissed.value.dateRaw && !value.includes(quickNlpDismissed.value.dateRaw)) {
  quickNlpDismissed.value = { ...quickNlpDismissed.value, dateRaw: null }
 }
 if (quickNlpDismissed.value.priorityRaw && !value.toLowerCase().includes(quickNlpDismissed.value.priorityRaw.toLowerCase())) {
  quickNlpDismissed.value = { ...quickNlpDismissed.value, priorityRaw: null }
 }
})
function dismissQuickNlpDate() {
 if (quickNlp.value.date) quickNlpDismissed.value = { ...quickNlpDismissed.value, dateRaw: quickNlp.value.date.raw }
}
function dismissQuickNlpPriority() {
 if (quickNlp.value.priority) quickNlpDismissed.value = { ...quickNlpDismissed.value, priorityRaw: quickNlp.value.priority.raw }
}
const draftKey = computed(() => `wao-todo-quick:${labels.identity}`)
let quickGeneration = 0
onBeforeUnmount(()=>{quickGeneration++})
watch(draftKey,()=>{ quickGeneration++; creating.value=false; quickError.value=''; quickNlpDismissed.value={}; try { const v=JSON.parse(localStorage.getItem(draftKey.value)||'null'); quick.value=v?.title||'';quickId.value=v?.id||'';quickSaved.value=!!v?.saved;quickFields.value={...emptyCapture(destinationProject.value?.id),...v?.fields} } catch { quickError.value='无法读取新任务草稿' } },{immediate:true,flush:'sync'})
watch(destinationProject, p => { if (!quick.value.trim()) quickFields.value.project=p?.id??'' }, { immediate:true })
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
  const nlp = quickNlp.value
  const effectiveFields: CaptureFields = {
   ...quickFields.value,
   due: quickFields.value.due || nlp.date?.due || '',
   pr: nlp.priority?.priority ?? quickFields.value.pr,
  }
  const payload={...capturePayload(effectiveFields),desc:'',title:nlp.cleanedTitle || quick.value.trim(),owner:session.userId}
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
  if(active()){ quick.value='';quickId.value='';quickSaved.value=false;quickNlpDismissed.value={};quickFields.value=emptyCapture(destinationProject.value?.id) }
 } catch(e:any) { if(active()) quickError.value=e.message||'任务未保存，请重试' }
 finally { if(active()) creating.value=false }
}
async function handleOverduePostpone() {
 if (postponingOverdue.value) return
 const targetDay = data.today
 const targets = searched.value
  .filter(task => deadlineInfo(task.due, targetDay, task.status === '已完成').overdue > 0)
  .map(task => ({ id: task.id, title: task.title, due: task.due, ...(projection.value.refs[task.id] ?? { taskId: task.id }) }))
 if (!targets.length) return
 if (targets.length > OVERDUE_INSTANT_LIMIT) {
  reschedule.value = true
  return
 }
 const member = session.userId
 postponingOverdue.value = true
 const undoItems: UndoBatchItem[] = []
 let failedCount = 0
 try {
  const groups = [...new Set(targets.map(item => item.taskId))]
  for (const taskId of groups) {
   if (member !== session.userId) break
   const pending = targets.filter(item => item.taskId === taskId)
   if (data.movingTask || data.movingSubtasks || data.taskSaveState(taskId) === 'error') {
    failedCount += pending.length
    continue
   }
   const groupApplied: UndoBatchItem[] = []
   for (const target of pending) {
    const current = target.subId ? data.subById(taskId, target.subId) : data.taskById(taskId)
    if (!current || current.due !== target.due || ('done' in current ? current.done : current.status === '已完成')) continue
    if (target.subId) data.updateSub(taskId, target.subId, { due: targetDay })
    else data.patchTask(taskId, { due: targetDay })
    groupApplied.push({ taskId, subId: target.subId, title: target.title, prevDue: target.due ?? '' })
   }
   if (!groupApplied.length) continue
   await data.flushTask(taskId)
   if (member !== session.userId) break
   if (data.taskSaveState(taskId) === 'error') failedCount += groupApplied.length
   else undoItems.push(...groupApplied)
  }
  if (member === session.userId) {
   if (undoItems.length) {
    todoUndo.recordBatch({
     batchAction: 'reschedule',
     title: `已将 ${undoItems.length} 项逾期任务顺延到今天`,
     items: undoItems,
    })
   }
   if (failedCount) toast(`${failedCount} 项逾期任务顺延未保存，请稍后重试`, 'ri-error-warning-line')
  }
 } finally {
  postponingOverdue.value = false
 }
}
function toggle(id:string) { collapsed.value=collapsed.value.includes(id)?collapsed.value.filter(x=>x!==id):[...collapsed.value,id] }
const headerProps = computed(() => ({
 saved:quickSaved.value, view:activeView.value, display:display.value, syncError:preferenceError.value,
 preferencesReady:preferencesReady.value, destination:destinationName.value, heading:heading.value,
 count:searched.value.length, selection:selection.value, navigationCollapsed:navigationCollapsed.value,
 creating:creating.value, error:quickError.value, nlpPreview:quickNlp.value,
}))
const footer = [{ id:'abandoned', name:'已放弃' }, { id:'completed', name:'已完成' }]
const directoryViews = computed(() => {
 const ids = [...nav, ...footer].map(item => item.id)
 ids.push(...(folders.value?.settings?.folders ?? []).map(folder => 'folder:' + folder.id))
 ids.push(...data.projects.map(p => 'project:' + p.id), ...visibleTags.value.map(tag => 'tag:' + tag))
 return Object.fromEntries(ids.map(id => {
  const mode = id === selection.value ? layout.value : layoutFor(id)
  return [id, TODO_VIEWS.find(v => v.id === mode && !(id === 'abandoned' && mode === 'quadrant')) ?? TODO_VIEWS[0]]
 }))
})

// 右键可以指向未打开的清单。先读取目标偏好，再只合并本次选择的布局。
const pendingLayout = ref<TodoLayout>()
watch([selection, navigationKey], () => {
 pendingLayout.value = undefined
 listMenu.value?.close()
}, { flush:'sync' })
watch([preferencesReady, pendingLayout, preferenceError], ([ready, mode, error]) => {
 if (!mode || (!ready && !error)) return
 pendingLayout.value = undefined
 if (ready) changeView({ layout:mode })
})
function selectLayout(id:string, mode:TodoLayout) {
 if (id === selection.value && preferencesReady.value) {
  pendingLayout.value = undefined
  updateView({ layout:mode })
  return
 }
 selection.value = id
 routeLayout.value = undefined
 pendingLayout.value = mode
}
function layoutActions(id:string):ContextAction[] {
 return TODO_VIEWS.filter(item => id !== 'abandoned' || item.id !== 'quadrant')
  .map(item => ({ ...item, checked:directoryViews.value[id]?.id === item.id, run:() => selectLayout(id, item.id) }))
}
function openDirectoryMenu(event:MouseEvent | KeyboardEvent, project?:Project) {
 if (!(event.target instanceof HTMLElement) || event.target.closest('input,textarea,select,[contenteditable]')) return
 if (event instanceof KeyboardEvent && event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
 event.preventDefault()
 event.stopPropagation()
 const row = event.target.closest<HTMLElement>('[data-scope]')
 const id = project ? 'project:' + project.id : row?.dataset.scope
 const label = project?.name ?? row?.dataset.name ?? '任务目录'
 const items:ContextAction[] = []
 if (id) {
  items.push(...layoutActions(id))
  if (id.startsWith('tag:')) {
   const source = id.slice(4)
   items.push({id:'rename-tag', label:'重命名标签', icon:'ri-pencil-line', separatorBefore:true,
    run:()=>{tagAction.value={mode:'rename',source}}})
  }
  const list = project ?? (id.startsWith('project:') ? data.projectById(id.slice(8)) : undefined)
  if (list) {
   const anchor = row ?? event.target
   if (folders.value?.canMove) items.push({ id:'move-folder', label:'移动清单到…', icon:'ri-folder-transfer-line', separatorBefore:true,
    run:()=>folders.value?.moveMenu(list, event, anchor) })
   items.push({id:'rename', label:'重命名清单', icon:'ri-pencil-line', separatorBefore:true, run:()=>editList(list)},
    {id:'settings', label:'清单设置', icon:'ri-settings-3-line', run:()=>{settingsList.value=list}})
  }
  items.push({id:'batch', label:batchMode.value && id===selection.value ? '退出批量选择' : '批量选择',
   icon:'ri-checkbox-multiple-line', separatorBefore:true, run:async()=>{
    const enable = id!==selection.value || !batchMode.value
    if (selection.value!==id) { selection.value=id; await nextTick() }
    if (selection.value===id) { batchMode.value=enable; batchSelected.value=[] }
   }})
  if (!['completed','abandoned'].includes(id)) items.push({id:'template', label:'使用任务模板', icon:'ri-file-copy-line',
   run:()=>{ if(selection.value!==id) selection.value=id; templatePicker.value=true }})
 } else {
  items.push({id:'create', label:'新建清单', icon:'ri-add-line', run:()=>editList()},
   {id:'folders', label:'新建文件夹', icon:'ri-folder-add-line', run:()=>folders.value?.newFolder()})
 }
 // 只有失败或冲突时才提供恢复入口，已完成的历史记录不占用界面。
 const targetButton = event.target.closest('button') ?? row ?? event.target
 if (queue.attentionCount || queue.pending.some(([, item]) => item.error)) {
  items.push({ id:'recover', label:'处理失败与冲突', icon:'ri-error-warning-line', separatorBefore:true,
   run:()=>recoveryMenu.value?.openAt(targetButton) })
 }
 // 窄屏目录可能仍在滚动，锚定行可让菜单跟随可见入口。
 const anchored = event instanceof KeyboardEvent || window.innerWidth <= 760
 const anchor = event.type==='click' ? event.currentTarget as HTMLElement
  : anchored ? targetButton : undefined
 if (id?.startsWith('tag:')) {
  items.push({id:'delete-tag', label:'删除标签', icon:'ri-delete-bin-line', danger:true, separatorBefore:true,
   run:()=>{tagAction.value={mode:'delete',source:id.slice(4)}}})
 }
 void listMenu.value?.openAt(event, label, items, anchor)
}
</script>
<template>
 <div data-todo-palette="default" :style="{'--todo-nav-width':navigationWidth+'px'}" class="task-workspace" :class="{'navigation-collapsed':navigationCollapsed,'is-mobile-nav':isMobile,'bounded-workspace':selection!=='review','matrix-workspace':layout==='quadrant' && selection!=='review'}" @dragend="clearSidebarDrag">
  <button v-if="isMobile && !navigationCollapsed" type="button" class="mobile-nav-backdrop" aria-label="收起待办导航" @click="navigationCollapsed=true" />
  <div v-show="!navigationCollapsed" class="navigation-pane" :class="{'is-mobile-drawer':isMobile}" :role="isMobile ? 'dialog' : undefined" :aria-modal="isMobile ? true : undefined" :aria-label="isMobile ? '智能清单与待办目录' : undefined">
   <nav v-scroll-indicator id="todo-navigation" class="task-navigation" aria-label="任务导航"
     @contextmenu="openDirectoryMenu($event)" @keydown="openDirectoryMenu($event)"
     @dragover="overSidebar" @dragleave="leaveSidebar" @drop="dropOnSidebar">
    <div class="directory-heading" data-tauri-drag-region="deep">
     <span>待办</span>
     <button v-if="selection!=='review'" class="touch-menu" :data-scope="selection" :data-name="heading" aria-label="当前清单操作" aria-haspopup="menu" @click="openDirectoryMenu($event)"><i class="ri-more-line" /></button>
     <button class="navigation-toggle" aria-label="收起待办导航" title="收起待办导航" :aria-expanded="true" aria-controls="todo-navigation" @click="navigationCollapsed=true"><i class="ri-layout-left-line" aria-hidden="true" /></button>
    </div>
    <button v-for="item in visibleNav" :key="item.id" :data-scope="item.id" :data-name="item.name" :data-todo-drop="item.id==='inbox' ? item.id : undefined" :class="{active:selection===item.id,'task-drop-target':item.id===sidebarTarget}" @click="selection=item.id">
     <TodoSmartIcon :scope="item.id" :today="data.today" :title="directoryViews[item.id]?.label" />{{ item.name }}
    </button>
    <TodoFolderNavigation ref="folders" :projects="data.projects" :selection="selection" :views="directoryViews" :layout-actions="layoutActions" :drop-target="sidebarTarget" @select="selection=$event" @menu="(project,event)=>openDirectoryMenu(event,project)" @create="editList()" />
    <template v-if="visibleTags.length">
      <p>标签</p>
      <div class="nav-tags" role="group" aria-label="任务标签">
        <button v-for="tag in visibleTags" :key="tag" :data-scope="'tag:'+tag" :data-name="'# '+tag"
          :data-todo-drop="'tag:'+tag" :aria-pressed="selection==='tag:'+tag"
          :class="{active:selection==='tag:'+tag,'task-drop-target':sidebarTarget==='tag:'+tag}" @click="selection='tag:'+tag">
          <TaskLabelChip :tag="tag" />
        </button>
      </div>
    </template>
    <small v-if="labels.error" role="alert">{{ labels.error }}<button @click="labels.load()">重试</button></small>
    <div class="nav-footer">
     <button v-for="item in footer" :key="item.id" :data-scope="item.id" :data-name="item.name" :class="{active:selection===item.id}" @click="selection=item.id">
      <i :class="directoryViews[item.id]?.icon" :title="directoryViews[item.id]?.label" aria-hidden="true" />{{ item.name }}
     </button>
     <button :class="{active:selection==='review'}" @click="selection='review'"><i class="ri-history-line"></i>每日回顾</button>
    </div>
   </nav>
   <PaneResizeHandle label="调整待办目录宽度" :storage-key="navigationKey" :default-width="210" :min="150" :max="480" @resize="navigationWidth=$event" />
  </div>
  <main class="workspace-main">
   <button v-if="selection==='review' && navigationCollapsed" class="mobile-review-nav-btn" aria-controls="todo-navigation" @click="navigationCollapsed=false"><i class="ri-layout-left-line" aria-hidden="true" />展开待办导航</button>
   <TodoDayView v-if="selection==='review'" v-model:date="selectedDay" @all="selection='all'" />
   <template v-else>
    <TodoListHeader v-if="layout==='quadrant' || data.taskLoadState==='error'" v-bind="headerProps" v-model:query="query" v-model:quick="quick" v-model:tags="quickFields.tags"
      @view="updateView" @display="changeDisplay" @retry="retryPreferences" @navigation="navigationCollapsed=false" @add="add" @protect="protect" @dismiss-nlp-date="dismissQuickNlpDate" @dismiss-nlp-priority="dismissQuickNlpPriority" />
    <p v-if="preferenceError" class="move-error" role="status"><span>{{preferenceError}}</span><button type="button" @click="retryPreferences()">重试同步视图</button></p>
    <p v-if="isSmartList && listVisibility.error" class="move-error" role="status"><span>{{listVisibility.error}}</span><button type="button" @click="listVisibility.retry()">重新读取</button></p>
    <p v-if="isSmartList && hiddenPendingProjects.length" class="move-error" role="status"><span>已隐藏的清单中有任务正在保存或保存失败：</span><button v-for="project in hiddenPendingProjects" :key="project.id" type="button" @click="selection='project:'+project.id">打开{{project.name}}</button></p>
    <p v-if="moving.error.value || order.state(orderScope).error || order.state(orderScope).dirty" class="move-error" role="alert"><span>{{moving.error.value || order.state(orderScope).error || '顺序尚未保存'}}</span><button v-if="order.state(orderScope).error || order.state(orderScope).dirty" type="button" @click="order.retry(orderScope)">重试保存顺序</button></p>
    <p v-if="data.taskLoadState==='error'" role="alert">任务读取失败<button @click="data.hydrate()">重试</button></p>
    <ProjectChecklistView palette="default" :allow-sidebar-drop="!navigationCollapsed" @sidebar-drag="startSidebarDrag" :selection-mode="batchMode" :selected-ids="batchSelected" @select="toggleBatch" @select-range="selectBatchRange" :hide-list-name="hideListName" hide-groups keep-scope-on-child-add :group-overdue="selection==='today'" v-else-if="layout!=='quadrant' && (!isSmartList || listVisibility.ready)" :key="selection" :state-key="`todo:${selection}:list`" :busy="moving.busy.value" @move="move" :items="filtered" :show-abandoned="selection==='abandoned'" :context-items="contextItems" :item-refs="projection.refs" :show-done="showDone" :collapsed="collapsed" :todo-view="activeView" :todo-display="display" :todo-tags="tagsFor" :query="query" @toggle="toggle" @reveal="selection='all'">
     <template #list-header><TodoListHeader v-bind="headerProps" v-model:query="query" v-model:quick="quick" v-model:tags="quickFields.tags"
      @view="updateView" @display="changeDisplay" @retry="retryPreferences" @navigation="navigationCollapsed=false" @add="add" @protect="protect" @dismiss-nlp-date="dismissQuickNlpDate" @dismiss-nlp-priority="dismissQuickNlpPriority" /></template>
     <template #section-action="{section}"><button v-if="section.id==='overdue' && section.count > 0" type="button" class="reschedule-button" :disabled="postponingOverdue" @click="handleOverduePostpone"><i class="ri-calendar-check-line" aria-hidden="true" /><span>{{ postponingOverdue ? '顺延中…' : '顺延到今天' }}</span></button></template>
    </ProjectChecklistView>
    <TaskQuadrantView :searching="!!query.trim()" :oldest-follow-up-first="activeView.sort==='followUp'" :allow-sidebar-drop="!navigationCollapsed" @sidebar-drag="startSidebarDrag" :add-project-id="destinationProject?.id ?? ''" :hide-list-name="hideListName" :selected-ids="batchSelected" :selection-mode="batchMode" @select="toggleBatch" v-else-if="layout==='quadrant' && (!isSmartList || listVisibility.ready)" :key="selection" :state-key="`todo:${selection}:quadrant`" :tasks="searched" :tag-options="[...new Set(scope.flatMap(task=>tagsFor(task.id)))]" :context-tasks="contextItems" :item-refs="projection.refs" :show-done="showDone" />
   </template>
  </main>
  <Teleport to="body">
   <section v-if="batchMode" id="todo-batch-toolbar" class="batch-toolbar" aria-label="批量操作">
    <WaoButton variant="ghost" aria-label="退出批量选择" title="退出批量选择（Esc）" @click="batchMode=false;batchSelected=[]"><i class="ri-close-line" aria-hidden="true" /></WaoButton>
    <span class="batch-count" role="status">已选 {{batchSelected.length}} 项</span>
    <WaoButton class="batch-expand" variant="ghost" :aria-expanded="batchToolsOpen" aria-controls="todo-batch-tools" @click="batchToolsOpen=!batchToolsOpen">
     批量操作 <i :class="batchToolsOpen?'ri-arrow-down-s-line':'ri-arrow-up-s-line'" aria-hidden="true" />
    </WaoButton>
    <div id="todo-batch-tools" class="batch-tools" :class="{'is-open':batchToolsOpen}">
     <div class="batch-selection">
      <WaoButton variant="ghost" :disabled="!searched.length" @click="batchSelected=searched.map(t=>t.id)">全选当前结果</WaoButton>
      <WaoButton variant="ghost" :disabled="!batchSelected.length" @click="batchSelected=[]">取消选择</WaoButton>
     </div>
     <TaskBatchActions v-model:selected-ids="batchSelected" :items="projection.items" :item-refs="projection.refs" @exit="batchMode=false;batchSelected=[]" />
    </div>
   </section>
  </Teleport>
  <OverdueRescheduleDialog v-if="reschedule" :items="searched" :item-refs="projection.refs" @close="reschedule=false" @saved="reschedule=false;toast(`已处理 ${$event} 项逾期任务`,'ri-check-line')" />
  <TaskTemplatePicker v-if="templatePicker" :project-id="destinationProject?.id ?? ''" :destination="destinationName" :invalid-destination="selection.startsWith('project:') && !destinationProject" @close="templatePicker=false" />
  <TaskNlQueueMenu ref="recoveryMenu" :key="navigationKey" @resolve-conflict="recoveryJob=$event" @retry="recoveryJob=$event" />
  <TaskNlCommandDialog v-if="recoveryJob" :mode="recoveryJob.mode" :task-id="recoveryJob.taskId ?? ''" :sub-id="recoveryJob.subId ?? ''"
    :review-job="recoveryJob.status==='CONFLICT' ? recoveryJob : null" :initial-instruction="queue.retryInstruction(recoveryJob)"
    :default-project-id="destinationProject?.id ?? ''" :default-project-name="destinationName"
    @close="recoveryJob=undefined" @submitted="recoveryJob=undefined; toast('指令已存本机，正在重新提交', 'ri-sparkling-2-line')"
    @applied="recoveryJob=undefined; toast('已按 AI 建议更新任务', 'ri-sparkling-2-line')" />
  <ContextActionMenu ref="listMenu" />
  <TodoUndoBar :elevated="batchMode" />
  <TodoTagDialog v-if="tagAction" v-bind="tagAction" :items="personal" :item-refs="projection.refs"
    @close="tagAction=undefined" @saved="tagSaved" />
  <TaskListDialog v-if="listDialog" :project="editingList" @close="listDialog=false" @saved="listSaved" />
  <ProjectSettingsModal v-if="settingsList" :project="settingsList" @close="settingsList=undefined" @deleted="settingsList=undefined;selection='all'" />
 </div>
</template>
<style scoped>
.reschedule-button {
  display:inline-flex;
  align-items:center;
  gap:4px;
  min-height:26px;
  padding:2px 10px;
  margin-left:auto;
  border:1px solid var(--wao-line-control);
  border-radius:var(--wao-radius-pill);
  background:var(--wao-bg-card);
  color:var(--wao-text-2);
  font-size:var(--wao-font-caption);
  font-weight:var(--wao-weight-heading);
  white-space:nowrap;
}
.reschedule-button:hover:not(:disabled) { background:var(--wao-bg-hover); color:var(--wao-text); }
.reschedule-button:disabled { opacity:.6; cursor:default; }
.task-workspace.navigation-collapsed {grid-template-columns:minmax(0,1fr);}
.navigation-toggle {display:inline-flex;align-items:center;justify-content:center;min-width:var(--wao-control-height);min-height:var(--wao-control-height);color:var(--wao-text-3);}

.navigation-pane { position:relative; min-width:0; min-height:0; }
.navigation-pane .pane-resize-handle { right:-3px; width:8px; }
.navigation-pane .pane-resize-handle::after { right:3px; }
@media(pointer:fine) {
 .navigation-pane .task-navigation { padding:var(--wao-space-1); }
 .navigation-pane .task-navigation :deep(button) { min-height:32px; padding-block:4px; }
 .navigation-pane .task-navigation :deep(.active) { background:var(--wao-bg-hover-2); color:var(--wao-text); font-weight:var(--wao-weight-heading); }
}
.task-navigation {
  --wao-bg-hover:color-mix(in srgb,var(--wao-text) 4%,transparent);
  box-sizing:border-box; height:100%;
}
.directory-heading { display:flex; align-items:center; color:var(--wao-text-3); padding-left:var(--wao-space-1); font-size:var(--wao-font-help); }
.directory-heading span { margin-right:auto; }
.directory-heading button { font-size:var(--wao-font-body); }
.touch-menu { display:none; }
@media(pointer:coarse) { .touch-menu { display:block; } .directory-heading button { min-width:44px; min-height:44px; } }
.task-workspace { position:relative; display:grid; grid-template-columns:min(var(--todo-nav-width),40cqi) minmax(0,1fr); min-height:calc(100dvh - 110px); color:var(--wao-text); font-family:var(--wao-font); font-size:var(--wao-font-body); }
.mobile-nav-backdrop {
  position:fixed;
  inset:0;
  z-index:calc(var(--wao-z-panel) - 1);
  padding:0;
  border:0;
  border-radius:0;
  background:var(--wao-mask-bg);
}
.mobile-nav-backdrop:hover { background:var(--wao-mask-bg); }
.navigation-pane.is-mobile-drawer {
  position:fixed;
  inset:0 auto 0 0;
  z-index:var(--wao-z-panel);
  width:min(296px, calc(100vw - 44px));
  height:100dvh;
  background:var(--wao-bg-card);
  border-right:1px solid var(--wao-line);
  box-shadow:var(--wao-shadow-modal);
}
.navigation-pane.is-mobile-drawer .pane-resize-handle { display:none; }
.navigation-pane.is-mobile-drawer .task-navigation {
  height:100%;
  max-height:none;
  border-right:0;
  padding-bottom:calc(var(--wao-space-4) + env(safe-area-inset-bottom));
}
.mobile-review-nav-btn { display:inline-flex; align-items:center; gap:6px; min-height:36px; padding:4px 10px; color:var(--wao-text-2); }
.move-error {
  display:flex;
  align-items:center;
  justify-content:space-between;
  flex-wrap:wrap;
  gap:var(--wao-space-1);
  margin:0 0 var(--wao-space-1);
  padding:var(--wao-space-1) 12px;
  border:1px solid var(--wao-warning-line);
  border-radius:var(--wao-radius-control);
  background:var(--wao-warning-bg);
  color:var(--wao-warning-strong);
  font-size:var(--wao-font-help);
  line-height:1.5;
}
.move-error > span { flex:1 1 180px; min-width:0; }
.move-error button {
  flex-shrink:0;
  white-space:nowrap;
  min-height:28px;
  padding:3px 10px;
  border:1px solid var(--wao-warning-line);
  border-radius:var(--wao-radius-control);
  background:var(--wao-bg-card);
  color:var(--wao-warning-strong);
  font-size:var(--wao-font-caption);
  font-weight:var(--wao-weight-heading);
}
.move-error button:hover { background:var(--wao-bg-hover); }
.move-error[role='alert'] {
  border-color:var(--wao-danger-line);
  background:var(--wao-danger-bg);
  color:var(--wao-danger-strong);
}
.move-error[role='alert'] button {
  border-color:var(--wao-danger-line);
  color:var(--wao-danger-strong);
}
.task-navigation { padding:var(--wao-space-2); border-right:1px solid var(--wao-line); overflow:auto; max-height:calc(100dvh - 110px); }
button { font:inherit; color:inherit; border:0; border-radius:var(--wao-radius-control); background:transparent; cursor:pointer; }
.task-navigation>button,.nav-footer>button { display:flex; gap:var(--wao-space-1); align-items:center; text-align:left; width:100%; min-height:38px; padding:var(--wao-space-1); overflow-wrap:anywhere; }
.task-navigation p { color:var(--wao-text-3); font-size:var(--wao-font-caption); margin:var(--wao-space-3) var(--wao-space-1) var(--wao-space-1); }
button:hover { background:var(--wao-bg-hover); }
.active,button[aria-pressed=true] { background:var(--wao-bg-hover-2); color:var(--wao-text); font-weight:var(--wao-weight-heading); }
.task-navigation > .task-drop-target,.task-navigation :deep(.task-drop-target > button:first-child) {
  outline:1px solid var(--wao-primary); outline-offset:-1px; background:var(--wao-primary-soft); color:var(--wao-primary-text);
}
.nav-tags { display:flex; flex-wrap:wrap; gap:6px; padding:2px var(--wao-space-1); }
.navigation-pane .task-navigation .nav-tags button {
  display:inline-flex; align-items:center; min-width:0; max-width:100%; min-height:0; padding:0;
  background:transparent; border-radius:var(--wao-radius-pill);
}
.nav-tags :deep(.label-chip) {
  padding:2px var(--wao-space-1);
  font-size:var(--wao-font-help);
  background:var(--wao-bg-sub-2);
  border:1px solid var(--wao-line);
  color:var(--wao-text-2);
}
.nav-tags button:is(:hover,.active,.task-drop-target) :deep(.label-chip) { outline:1px solid var(--wao-text-3); outline-offset:1px; }
.nav-tags button:is(.active,.task-drop-target) :deep(.label-chip) { outline-color:var(--wao-text); color:var(--wao-text); font-weight:var(--wao-weight-heading); }
@media(pointer:coarse) { .navigation-pane .task-navigation .nav-tags button { min-height:44px; min-width:44px; } }
.nav-footer { border-top:1px solid var(--wao-line); margin-top:var(--wao-space-2); padding-top:var(--wao-space-2); }
.workspace-main { min-width:0; padding:var(--wao-space-3); }
.workspace-main :deep(.todo-list-header button[aria-pressed=true]) {
  background:var(--wao-bg-hover-2);
  color:var(--wao-text);
  border:1px solid var(--wao-line-control);
  font-weight:var(--wao-weight-heading);
}
.workspace-main :deep(.todo-list-header .quick-add button:not(:disabled)) {
  background:var(--wao-primary);
  color:var(--wao-on-primary);
  padding-inline:12px;
  font-weight:var(--wao-weight-heading);
}
.workspace-main :deep(.todo-list-header .quick-add button:not(:disabled):hover) {
  background:var(--wao-primary-hover);
}
.batch-toolbar {
 position:fixed; z-index:90; left:50%; bottom:calc(var(--wao-space-1) + env(safe-area-inset-bottom)); transform:translateX(-50%);
 width:max-content; max-width:calc(100% - var(--wao-space-2)); padding:6px 10px;
 border:1px solid var(--wao-line-control); border-radius:var(--wao-radius-card); background:var(--wao-bg-card); box-shadow:var(--wao-shadow-pop);
 color:var(--wao-text); font:400 var(--wao-font-body)/1.5 var(--wao-font);
}
.batch-toolbar,.batch-tools,.batch-selection { display:flex; align-items:center; justify-content:center; flex-wrap:wrap; gap:6px; }
.batch-selection { padding-right:6px; border-right:1px solid var(--wao-divider); }
.batch-count { white-space:nowrap; font-weight:var(--wao-weight-heading); font-variant-numeric:tabular-nums; color:var(--wao-text); padding-inline:4px; }
.batch-toolbar .batch-expand { display:none; }
.batch-toolbar :deep(.wao-button) { min-height:30px; padding:3px 10px; font-size:var(--wao-font-caption); white-space:nowrap; }
.batch-toolbar :deep(.wao-button--ghost) { color:var(--wao-text-2); }
.batch-toolbar :deep(.wao-button--ghost:hover:not(:disabled)) { color:var(--wao-text); background:var(--wao-bg-hover); }
.batch-toolbar :deep(.wao-button:disabled) { opacity:.5; cursor:default; }
.batch-toolbar :deep(.batch-actions) { justify-content:center; }
@media (max-width:760px) {
 .batch-toolbar { bottom:calc(54px + var(--wao-space-1) + env(safe-area-inset-bottom)); width:calc(100% - var(--wao-space-2)); justify-content:space-between; padding-block:4px; }
 .batch-selection { padding-right:0; border-right:0; }
 .batch-toolbar .batch-expand { display:inline-flex; }
 .batch-tools {
  display:none; position:absolute; inset-inline:0; bottom:calc(100% + var(--wao-space-1)); max-height:40dvh; overflow:auto;
  padding:var(--wao-space-1); border:1px solid var(--wao-line-control); border-radius:var(--wao-radius-card);
  background:var(--wao-bg-card); box-shadow:var(--wao-shadow-pop);
 }
 .batch-tools.is-open { display:flex; }
}
button:focus-visible,input:focus-visible { outline:2px solid var(--wao-primary); outline-offset:2px; }
.bounded-workspace { flex:1; width:100%; min-height:0; overflow:hidden; }
.bounded-workspace .workspace-main { display:flex; flex-direction:column; min-height:0; overflow:hidden; }
.bounded-workspace .task-navigation { min-height:0; max-height:none; }
.bounded-workspace :deep(.checklist-layout) { flex:1; min-height:0; overflow:hidden; align-items:stretch; grid-template-rows:minmax(0,1fr); }
.bounded-workspace :deep(.checklist-tasks),.bounded-workspace :deep(.checklist-detail) { min-height:0; max-height:none; overflow:auto; overscroll-behavior:contain; }
.bounded-workspace :deep(.checklist-detail) { position:static; overflow:hidden; }
.bounded-workspace :deep(.checklist-divider) { min-height:0; }
.bounded-workspace :deep(.checklist-layout.is-compact) { display:flex; flex-direction:column; overflow:hidden; }
.bounded-workspace :deep(.is-compact .checklist-list-pane) { flex:1; min-height:0; height:auto; }
@container app-main (max-width:760px) { .bounded-workspace :deep(.checklist-layout) {display:flex;flex-direction:column;overflow:hidden;} .bounded-workspace :deep(.checklist-list-pane) {flex:1;min-height:0;height:auto;padding-right:0;} }
@container app-main (max-width:1000px) { .workspace-main {padding:var(--wao-space-2);} }
@container app-main (max-width:600px) {
 .task-workspace {display:flex;flex-direction:column;}
 .directory-heading {position:sticky; top:0; z-index:1; background:var(--wao-bg-card);}
 .navigation-pane .pane-resize-handle {display:none;}
 .bounded-workspace {display:flex;flex-direction:column;}
 .bounded-workspace .workspace-main {flex:1;padding:var(--wao-space-1) 12px;}
 .task-navigation button {min-height:44px;}
}
.bounded-workspace :deep(.checklist-layout.popup-detail) { display:grid; overflow:hidden; }
.bounded-workspace :deep(.popup-detail .checklist-list-pane) { height:auto; min-height:0; }
.bounded-workspace :deep(.checklist-layout.detail-collapsed) { display:grid; overflow:hidden; }
.bounded-workspace :deep(.detail-collapsed .checklist-list-pane) { height:auto; min-height:0; }
.bounded-workspace :deep(.detail-collapsed .checklist-tasks) { max-height:none; }
</style>
