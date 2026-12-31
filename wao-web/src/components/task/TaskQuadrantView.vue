<script setup lang="ts">
import TaskProgressCircle from './TaskProgressCircle.vue'
import TaskBranchToggle from '@/components/task/TaskBranchToggle.vue'
import { useQuadrantFolds } from '@/composables/quadrantFolds'
import { taskExecutionLabel } from '@/utils/taskSchedule'
import TaskRowLabels from './TaskRowLabels.vue'
import TaskFollowUpLabel from './TaskFollowUpLabel.vue'
import { sortByOldestFollowUp } from '@/utils/taskFollowUp'
import { useTaskPinsStore } from '@/stores/taskPins'
import { useTaskScrollMemory } from '@/composables/taskViewMemory'
import { useProjectItemActions } from '@/composables/projectItemActions'
import { withProjectAncestors, type ProjectItemRefs } from '@/utils/projectWorkItems'
import TaskOrderStatus from './TaskOrderStatus.vue'
import { useTaskOrderStore } from '@/stores/taskOrder'
import { taskDropAfter } from '@/utils/taskDrop'
import { useSubtaskDragReorder } from '@/composables/subtaskDragReorder'
import ProjectChecklistView from './ProjectChecklistView.vue'
import { computed, nextTick, ref, watch } from 'vue'
import { useMemberPreference } from '@/composables/memberPreference'
import { useTaskLabelsStore } from '@/stores/taskLabels'
import { defaultQuadrantRules, decodeQuadrantRules, type QuadrantRule } from '@/utils/taskQuadrantRules'
import { matchesTaskWorkspaceFilter } from '@/utils/taskWorkspaceFilter'
import TaskFilterSelect from './TaskFilterSelect.vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import { useDataStore } from '@/stores/data'
import QuadrantQuickAdd from './QuadrantQuickAdd.vue'
import { useDeco } from '@/composables/deco'
import { useSettle } from '@/composables/completion'
import { toast } from '@/composables/toast'
import { TASK_QUADRANTS, foldQuadrantRows, taskQuadrantRows } from '@/utils/taskQuadrants'
import { annotateTreeRows } from '@/utils/taskHierarchy'
import SaveHint from '@/components/ui/SaveHint.vue'
import AddSubtaskButton from './AddSubtaskButton.vue'
import TaskContextMenu from './TaskContextMenu.vue'
import type { Priority, Task } from '@/types'
import { isTaskFinished } from '@/utils/projectCompletion'

const props = defineProps<{ searching?: boolean; oldestFollowUpFirst?: boolean; addProjectId?: string; hideListName?: boolean; stateKey?: string; tasks: Task[]; selectedIds: string[]; showDone: boolean; completionToggle?: boolean; selectionMode?: boolean; allowSidebarDrop?: boolean; projectId?: string; itemRefs?: ProjectItemRefs; contextTasks?: Task[]; tagOptions?: string[] }>()
const emit = defineEmits<{ select: [id: string]; 'update:showDone': [value: boolean]; 'sidebar-drag': [id: string, event: DragEvent] }>()
const data = useDataStore()
const today = computed(() => data.today)
const order = useTaskOrderStore()
const pins=useTaskPinsStore()
const orderScope = computed(() => props.projectId ? `project:${props.projectId}` : 'all')
const orderingOver = ref<{ id: string; after: boolean } | null>(null)
const adding = ref<Priority | null>(null)
const itemActions = useProjectItemActions(() => props.itemRefs)
const sourceId = itemActions.sourceId
function quadrantExecutionLabel(task: Task): string {
  const full = taskExecutionLabel(task, today.value)
  return full.replace('（未指定时间）', '')
}
function locateParent(event: MouseEvent, id: string) {
  const key = props.itemRefs?.[id]?.parentKey
  if (!key) return
  // 自定义象限可能重复展示同一组任务，只在当前列表定位。
  const list = (event.currentTarget as HTMLElement).closest('.quadrant-list')
  const parent = Array.from(list?.querySelectorAll<HTMLElement>('.quadrant-task') ?? [])
    .find(row => row.id === `quadrant-item-${key}`)
  if (!parent) return itemActions.open(key)
  parent.scrollIntoView({ block: 'nearest' })
  parent.focus({ preventScroll: true })
}
const contextMenu = ref<InstanceType<typeof TaskContextMenu> | null>(null)
const { decoTask } = useDeco()
const { begin, cancel, isSettling } = useSettle(450)
const dragId = ref<string | null>(null)
const dragSourcePriority = ref<Priority | null>(null)
const dropTarget = ref<Priority | null>(null)
const expanded = ref<Priority | null>(null)
const savingIds = ref<string[]>([])
// Completion changes are queued per source task. Other children can be checked
// while the preceding revision is still in flight. Structural moves stay exclusive.
const completionLocked = (id: string) => !!data.movingSubtasks || !!data.movingTask || !!data.taskConflicts[sourceId(id)]
const finished = isTaskFinished
const doneCount = computed(() => props.tasks.filter(finished).length)
const busy = (id: string) => savingIds.value.includes(id) || itemActions.busy(id)
// 完成请求未落库或失败时仍留在原象限，始终提供重试入口。
const treeRows = computed(() => {
  const matches = props.tasks.filter(task => task.workItemType!=='note' && task.status!=='已放弃' && ( props.showDone || !finished(task) || isSettling(task.id)
    || (busy(task.id) && !data.localSaved.has(sourceId(task.id))) || data.taskSaveState(sourceId(task.id)) === 'error'))
  const visible = withProjectAncestors(matches, props.contextTasks ?? props.tasks)
  const manual = order.sort(orderScope.value, visible, t => t.id)
  const sorted = pins.sort(props.oldestFollowUpFirst ? sortByOldestFollowUp(manual) : manual)
  return taskQuadrantRows(sorted).map(({ task, ...family }) => ({ ...decoTask(task), ...family }))
})
const labels = useTaskLabelsStore()
watch(() => labels.identity, () => { if (!labels.ready && !labels.loading) void labels.load() }, {immediate:true})
const rules = useMemberPreference(computed(()=>`task-quadrants-v1:${props.projectId ?? 'personal'}`),decodeQuadrantRules,JSON.stringify)
const editingRule = ref<number|null>(null)
const draftRule = ref<QuadrantRule>(defaultQuadrantRules()[0]!)
watch([()=>labels.identity,()=>props.projectId],()=>{editingRule.value=null;draftRule.value=defaultQuadrantRules()[0]!})
const customized = computed(()=>rules.value.value.some(r=>r.custom))
function editRule(index:number) { draftRule.value=JSON.parse(JSON.stringify(rules.value.value[index]!)); editingRule.value=index }
function saveRule() { if(editingRule.value===null)return; void rules.set(rules.value.value.map((r,i)=>i===editingRule.value?{...draftRule.value,custom:true}:r));editingRule.value=null }
function resetRule() { if(editingRule.value===null)return; void rules.set(rules.value.value.map((r,i)=>i===editingRule.value?defaultQuadrantRules()[i]!:r));editingRule.value=null }
const viewScope = () => props.stateKey ?? `project:${props.projectId ?? 'all'}:quadrant`
const { folded, toggleFold } = useQuadrantFolds(viewScope)
const sections = computed(() => TASK_QUADRANTS.map((quadrant,index) => {
 const rule=rules.value.value[index]!
 const candidates=new Set(props.tasks.map(t=>t.id))
 const matching=treeRows.value.filter(task=>{ if(!candidates.has(task.id))return false; const ref=props.itemRefs?.[task.id]; return rule.custom ? matchesTaskWorkspaceFilter({...task,pr:task.quadrantPriority},labels.get(ref?.taskId??task.id,ref?.subId).tags,rule,today.value) : task.quadrantPriority===quadrant.priority })
 const roots=new Set(matching.map(task=>task.rootId))
 const visible=treeRows.value.filter(task=>roots.has(task.rootId))
 const foldedRows = foldQuadrantRows(visible, props.searching ? new Set<string>() : folded.value, () => true, t => finished(t))
 return {
   ...quadrant,
   label: rule.name,
   tasks: annotateTreeRows(foldedRows).map(t => ({ ...t, contextOnly: !candidates.has(t.id) })),
   count: roots.size,
 }
}))
function isFamilySelected(task: { depth: number; rootId: string; parentTaskId?: string | null }) {
  if (task.depth <= 0) return false
  if (props.selectedIds.includes(task.rootId) || detail.value?.id === task.rootId) return true
  if (task.parentTaskId && (props.selectedIds.includes(task.parentTaskId) || detail.value?.id === task.parentTaskId)) return true
  return false
}
const scrollRoot = ref<HTMLElement | null>(null)
const rememberScroll = useTaskScrollMemory(scrollRoot, viewScope, () => sections.value.map(s => s.tasks.length).join(','))
// 自定义规则允许同一任务出现在两侧，以点击的格子决定详情位置。
const detail = ref<{ id: string; column: number } | null>(null)
const detailItems = computed(() => props.contextTasks ?? props.tasks)
let origin: HTMLElement | null = null
function toggleItem(event: Event, id: string, index: number) {
  const target = event.currentTarget as HTMLElement
  origin = target.querySelector<HTMLButtonElement>('.quadrant-title') ?? target
  if (detail.value?.id === id) return closeDetail()
  detail.value = { id, column: index % 2 === 0 ? 2 : 1 }
  void nextTick(() => {
    if (event instanceof KeyboardEvent || !origin?.getClientRects().length) {
      scrollRoot.value?.querySelector<HTMLButtonElement>('[aria-label="关闭任务详情"]')?.focus({ preventScroll: true })
    }
  })
}
function dismissOnBlankClick(event: MouseEvent) {
  const target = event.target
  if (!detail.value || event.defaultPrevented || !(target instanceof Element)) return
  // 只响应空白背景。任务行、快捷操作和详情编辑器仍处理自己的点击。
  if (target.matches('.quadrant-view, .quadrant-toolbar, .quadrants, .quadrant, .quadrant > header, .quadrant-actions, .quadrant-list')
    || target.closest('.quadrant-empty')) {
    detail.value = null
  }
}
function closeDetail() {
  detail.value = null
  void nextTick(() => origin?.focus({ preventScroll: true }))
}
watch([viewScope, () => labels.identity, () => props.selectionMode], () => { detail.value = null })
watch(() => detail.value && detailItems.value.some(task => task.id === detail.value?.id), exists => {
  if (exists === false) detail.value = null
})
watch(() => !!detail.value, (active, _, onCleanup) => {
  if (!active) return
  // 让菜单、评论和输入法先处理 Esc，避免一次按键关掉两层。
  function escape(event: KeyboardEvent) {
    if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229) return
    if (event.target instanceof Element && event.target !== document.body && !scrollRoot.value?.contains(event.target)) return
    event.preventDefault()
    closeDetail()
  }
  window.addEventListener('keydown', escape)
  onCleanup(() => window.removeEventListener('keydown', escape))
})
const isChild = (id: string) => treeRows.value.some(task => task.id === id && task.rootId !== id)
async function save(id: string, change?: () => void) {
  if (!data.taskById(sourceId(id))) return
  if (change) {
    if (completionLocked(id)) return
    const queued = data.taskSaveState(sourceId(id)) === 'saving'
    change()
    // persistTask already scheduled a drain, including edits made during a PUT.
    if (!queued) void data.flushTask(sourceId(id))
    return
  }
  if (busy(id)) return
  savingIds.value.push(id)
  try {
    await data.flushTask(sourceId(id))
  } finally { savingIds.value = savingIds.value.filter((value) => value !== id) }
}
async function setPriority(id: string, priority: Priority) {
  if (isChild(id) || customized.value) return
  const task = props.tasks.find(item => item.id === id)
  const changed = !!task && task.pr !== priority
  await itemActions.priority(id, priority)
  if (changed) {
    const targetSection = sections.value.find(section => section.priority === priority)
    if (targetSection) toast(`已移至《${targetSection.label}》`, 'ri-drag-move-2-line')
  }
}
async function toggleComplete(id: string) {
  await save(id, () => {
    const ref = itemActions.source(id)
    if (ref.subId) data.setSubState(ref.taskId, ref.subId, data.subById(ref.taskId, ref.subId)?.done ? '未开始' : '已完成')
    else data.toggleComplete(id)
    if (ref.subId ? data.subById(ref.taskId, ref.subId)?.done : data.taskById(id)?.status === '已完成') begin(id)
    else cancel(id)
  })
}
const canDragPriority = (id: string) => !customized.value && !isChild(id)
const canDrag = (task: { id: string; contextOnly: boolean }) => !busy(task.id) && !props.selectionMode
  && (canDragPriority(task.id) || (props.allowSidebarDrop && !task.contextOnly))
const subtaskDrag = useSubtaskDragReorder({
  refs: () => props.itemRefs,
  siblingKeys: (identity) => {
    const parentKey = identity.kind === 'embedded'
      ? (identity.parentSubId ? `sub:${identity.taskId}:${identity.parentSubId}` : identity.taskId)
      : identity.parentTaskId
    return treeRows.value.filter(row => row.parentTaskId === parentKey).map(row => row.id)
  },
  disabled: (id) => props.selectionMode || busy(id) || props.oldestFollowUpFirst || false,
})
const canDragRow = (task: { id: string; depth: number; contextOnly: boolean }) =>
  task.depth > 0 ? subtaskDrag.canDragItem(task.id) : canDrag(task)
function startDrag(event: DragEvent, task: { id: string; depth: number; contextOnly: boolean }) {
  if (task.depth > 0) {
    if (!subtaskDrag.onDragStart(event, task.id)) event.preventDefault()
    return
  }
  if (!canDrag(task)) { event.preventDefault(); return }
  const id = task.id
  dragId.value = canDragPriority(id) ? id : null
  dragSourcePriority.value = canDragPriority(id) ? (props.tasks.find(item => item.id === id)?.pr ?? null) : null
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', id)
  }
  if (props.allowSidebarDrop && !task.contextOnly) emit('sidebar-drag', id, event)
}
function endDrag(event?: DragEvent) {
  if (subtaskDrag.dragging.value) {
    subtaskDrag.onDragEnd(event)
    return
  }
  dragId.value = null; dragSourcePriority.value = null; dropTarget.value = null; orderingOver.value = null
}
function isCrossQuadrantDropTarget(priority: Priority) {
  return !!dragId.value && !subtaskDrag.dragging.value && dropTarget.value === priority && dragSourcePriority.value !== priority
}
function onQuadrantDragOver(event: DragEvent, priority: Priority) {
  if (subtaskDrag.isSubtaskDragEvent(event)) return
  event.preventDefault()
  dropTarget.value = priority
}
function onQuadrantDragLeave(event: DragEvent, priority: Priority) {
  if (subtaskDrag.isSubtaskDragEvent(event)) return
  const current = event.currentTarget as HTMLElement | null
  const related = event.relatedTarget as Node | null
  if (current && related && current.contains(related)) return
  if (dropTarget.value === priority) dropTarget.value = null
}
function drop(event: DragEvent, priority: Priority) {
  if (subtaskDrag.isSubtaskDragEvent(event)) {
    subtaskDrag.onDragEnd(event)
    return
  }
  event.preventDefault()
  const id = dragId.value
  endDrag()
  if (id && props.tasks.some((task) => task.id === id)) void setPriority(id, priority)
}
function onTaskDragOver(event: DragEvent, task: { id: string; depth: number }) {
  if (subtaskDrag.isSubtaskDragEvent(event)) {
    subtaskDrag.onDragOver(event, task.id)
    return
  }
  event.preventDefault()
  event.stopPropagation()
  orderingOver.value = !props.oldestFollowUpFirst && dragId.value && dragId.value !== task.id
    ? { id: task.id, after: taskDropAfter(event) }
    : null
}
function onTaskDragLeave(event: DragEvent, task: { id: string }) {
  if (subtaskDrag.isSubtaskDragEvent(event)) {
    subtaskDrag.onDragLeave(event, task.id)
    return
  }
  orderingOver.value = null
}
async function dropOnTask(event: DragEvent, target: Task) {
  if (subtaskDrag.isSubtaskDragEvent(event)) {
    await subtaskDrag.onDrop(event, target.id)
    return
  }
  event.preventDefault()
  event.stopPropagation()
  const id = dragId.value, after = taskDropAfter(event)
  endDrag()
  const source = props.tasks.find(t => t.id === id)
  if (!source || source.id === target.id || busy(source.id) || isChild(source.id) || isChild(target.id)) return
  if (source.pr !== target.pr) await setPriority(source.id, target.pr)
  if (props.oldestFollowUpFirst || itemActions.isSub(source.id) || itemActions.isSub(target.id)) return
  await order.move(orderScope.value, props.tasks.filter(t => !itemActions.isSub(t.id)).map(t => t.id), source.id, target.id, after)
}
function createTask(priority: Priority) {
  adding.value = priority
}
function openTaskMenu(event: MouseEvent | KeyboardEvent, id: string) {
  const task = (props.contextTasks ?? props.tasks).find(t => t.id === id)
  if (!task) return
  if (event instanceof KeyboardEvent) {
    if (!(event.shiftKey && event.key === 'F10') && event.key !== 'ContextMenu') return
    event.preventDefault()
  } else {
    if (event.target instanceof Element && event.target.closest('input:not([type=checkbox]), textarea, [contenteditable="true"]')) return
  }
  contextMenu.value?.openAt(event, task, [
    { id:'complete',label:task.status==='已完成'?'重新打开任务':'完成任务',icon:task.status==='已完成'?'ri-restart-line':'ri-checkbox-circle-line',disabled:completionLocked(id),run:()=>toggleComplete(id) },
  ])
}
</script>

<template>
  <div ref="scrollRoot" class="quadrant-view" @scroll.capture="rememberScroll" @click="dismissOnBlankClick">
    <div class="quadrant-toolbar">
      <TaskOrderStatus :scope="orderScope" /><span v-if="customized">自定义筛选</span>
      <button v-if="doneCount && (!itemRefs || completionToggle)" :aria-expanded="showDone" @click="emit('update:showDone', !showDone)">{{ showDone ? '收起' : '展开' }}已完成 · {{ doneCount }}</button>
    </div>
    <div v-if="rules.error.value || labels.error" role="alert">{{ rules.error.value || labels.error }}<button @click="rules.retry(); labels.load()">重试</button></div><div class="quadrants" :class="{ expanded, inspecting: detail }">
      <section v-for="(section, index) in sections" v-show="(!expanded || expanded === section.priority) && detail?.column !== index % 2 + 1" :key="section.priority"
        class="quadrant" :class="{ 'drop-target': dragId && !subtaskDrag.dragging.value && dropTarget === section.priority, 'cross-drop-target': isCrossQuadrantDropTarget(section.priority) }"
        :aria-label="section.label" :style="{ '--quadrant-color': section.color }"
        @dragover="onQuadrantDragOver($event, section.priority)" @dragleave="onQuadrantDragLeave($event, section.priority)" @drop="drop($event, section.priority)">
        <header>
          <span class="quadrant-dot"></span>
          <h2 :title="`${section.priority} · ${section.hint}`">{{ section.label }}</h2>
          <span class="quadrant-count">{{ section.count }}</span>
          <div class="quadrant-actions"><button :aria-label="`编辑象限 ${section.label}`" @click="editRule(index)"><i class="ri-more-line"></i></button>
            <button :aria-label="`在${section.label}新建任务`" title="新建任务" @click="createTask(section.priority)"><i class="ri-add-line"></i></button>
            <button :aria-label="`${expanded ? '还原' : '放大'}${section.label}`" :aria-expanded="expanded === section.priority"
              :title="expanded ? '还原四象限' : '放大象限'" @click="expanded = expanded ? null : section.priority"><i :class="expanded ? 'ri-contract-left-right-line' : 'ri-expand-diagonal-line'"></i></button>
          </div>
        </header>
        <div :data-task-scroll="section.priority" class="quadrant-list" tabindex="0" :aria-label="`${section.label}任务列表`">
          <div v-if="isCrossQuadrantDropTarget(section.priority)" class="quadrant-drop-hint" role="status" aria-live="polite">
            <i class="ri-drag-move-2-line" aria-hidden="true" />
            <span>松手移至《{{ section.label }}》</span>
          </div>
          <QuadrantQuickAdd v-if="adding === section.priority" :priority="section.priority" :label="section.label" :project-id="addProjectId ?? projectId ?? ''" @close="adding = null" />
          <article v-for="task in section.tasks" :key="task.id" :id="`quadrant-item-${task.id}`" class="quadrant-task"
            :style="{ '--sub-depth': Math.min(task.depth, 6) }"
            tabindex="0" :aria-label="`任务：${task.title}`" @click.self="toggleItem($event, task.id, index)"
            @keydown.enter.self.prevent="toggleItem($event, task.id, index)" @keydown="openTaskMenu($event, task.id)" @contextmenu="openTaskMenu($event, task.id)"
            :class="{
              'context-only': task.contextOnly,
              done: task.status === '已完成',
              dragging: dragId === task.id || subtaskDrag.dragging.value?.itemKey === task.id,
              selected: selectedIds.includes(task.id) || detail?.id === task.id,
              'is-subtask': task.depth > 0,
              'is-subtask-reorderable': task.depth > 0 && subtaskDrag.canDragItem(task.id),
              'is-expanded-parent': task.hasVisibleChildren,
              'is-last-in-family': task.isLastInFamily,
              'is-parent-selected': isFamilySelected(task),
              'order-before': orderingOver?.id === task.id && !orderingOver.after,
              'order-after': orderingOver?.id === task.id && orderingOver.after,
              'sub-order-before': subtaskDrag.over.value?.itemKey === task.id && !subtaskDrag.over.value.after,
              'sub-order-after': subtaskDrag.over.value?.itemKey === task.id && subtaskDrag.over.value.after,
            }"
            :draggable="canDragRow(task)" @dragstart="startDrag($event, task)" @dragend="endDrag($event)"
            @dragover="onTaskDragOver($event, task)"
            @dragleave="onTaskDragLeave($event, task)" @drop="dropOnTask($event, task)">
            <span v-if="task.hasVisibleChildren" class="parent-tree-stem" aria-hidden="true" />
            <span v-if="task.guides.length" class="subtask-guides" aria-hidden="true">
              <span v-for="guide in task.guides" :key="guide.level" class="subtask-guide" :class="`is-${guide.kind}`"
                :style="{ '--guide-level': guide.level }" />
            </span>
            <span v-if="task.depth > 0 && subtaskDrag.canDragItem(task.id)" class="subtask-drag-handle"
              title="拖拽调整子任务顺序" aria-hidden="true"><i class="ri-draggable"></i></span>
            <button v-if="selectionMode" :disabled="task.contextOnly" class="quadrant-select" :aria-label="`选择任务 ${task.title}`" :aria-pressed="selectedIds.includes(task.id)"
              @click="emit('select', task.id)"><i :class="selectedIds.includes(task.id) ? 'ri-checkbox-circle-fill' : 'ri-checkbox-blank-circle-line'"></i></button>
            <button v-else class="quadrant-complete" :aria-label="`${task.status === '已完成' ? '重新打开' : '完成任务'} ${task.title}`"
              :aria-pressed="task.status === '已完成'" :disabled="completionLocked(task.id)" @click="toggleComplete(task.id)">
              <TaskProgressCircle :size="task.depth > 0 ? 'sm' : 'md'" :status="task.status" :priority="itemRefs?.[task.id]?.priorityUnset ? task.quadrantPriority : task.pr" />
            </button>
            <div class="quadrant-task-body" @click.self="toggleItem($event, task.id, index)" :class="{ 'has-error': data.taskSaveState(sourceId(task.id)) === 'error' }">
              <div class="quadrant-title-group" @click.self="toggleItem($event, task.id, index)">
                <button class="quadrant-title" :aria-pressed="detail?.id === task.id" :draggable="task.depth === 0 && canDrag(task)" @click="toggleItem($event, task.id, index)"><i v-if="pins.has(task.id)" class="ri-pushpin-line" aria-label="已置顶" />{{ task.title }}</button>
                <TaskBranchToggle v-if="task.descendantCount && !searching" :title="task.title" :collapsed="task.collapsed"
                  :count="task.descendantCount" :done-count="task.doneDescendantCount" @toggle="toggleFold(task.id)" />
              </div>
              <TaskFollowUpLabel :task="task" :today="today"
                :task-id="itemActions.source(task.id).taskId" :sub-id="itemActions.source(task.id).subId" />
              <span v-if="itemRefs?.[task.id]?.priorityUnset && itemRefs?.[task.id]?.parentKey" class="save-hint" title="未单独设置优先级，跟随父任务">继承</span>
              <span v-if="task.contextOnly" class="save-hint" title="仅展示父子关系，不计入本象限数量">父任务</span>
              <span v-if="task.unfinishedSubCount" class="save-hint" :title="`仍有 ${task.unfinishedSubCount} 项子项未收尾`">{{ task.unfinishedSubCount }} 项未收尾</span>
              <div class="quadrant-meta">
                <TaskRowLabels :tags="labels.get(itemActions.source(task.id).taskId, itemActions.source(task.id).subId).tags" />
                <span v-if="task.start || task.startAt" class="quadrant-execution" :title="taskExecutionLabel(task, today)">{{ quadrantExecutionLabel(task) }}</span>
                <span v-if="task.due" class="quadrant-due" :style="{ color: task.dueColor }">{{ task.dueStr }}</span>
                <button v-if="task.depth === 0 && itemRefs?.[task.id]?.parentKey" class="quadrant-parent" :title="`定位父任务：${itemRefs[task.id]!.parentTitle}`" @click="locateParent($event, task.id)">↳ {{ itemRefs[task.id]!.parentTitle }}</button>
                <span v-else-if="task.depth === 0 && !hideListName" class="quadrant-project" :title="task.projName"><i class="ri-inbox-2-line"></i>{{ task.projName }}</span>
              </div>
              <div v-if="data.taskSaveState(sourceId(task.id)) === 'error' || (data.taskDraftErrors[sourceId(task.id)] && data.taskSaveState(sourceId(task.id)) === 'saving')" class="quadrant-save" aria-live="polite">
                <span v-if="data.taskDraftErrors[sourceId(task.id)]" role="alert">本机草稿写入失败，请勿退出应用</span>
                <button v-else-if="data.taskConflicts[sourceId(task.id)]" @click="itemActions.open(task.id)">查看版本冲突</button>
                <SaveHint v-else :saving="false" :failed="true" />
                <button v-if="!busy(task.id) && !data.taskConflicts[sourceId(task.id)]" @click="save(task.id)">重试保存</button>
              </div>
            </div>
            <AddSubtaskButton v-if="!selectionMode && !task.contextOnly && task.workItemType !== 'note' && task.status !== '已放弃'"
              :title="task.title" :disabled="busy(task.id) || completionLocked(task.id)" @add="contextMenu?.edit(task, 'child')" />
            <button type="button" class="quadrant-more" :aria-label="`更多任务操作：${task.title}`" aria-haspopup="menu" @click="openTaskMenu($event, task.id)"><i class="ri-more-line"></i></button>
          </article>
          <div v-if="!section.tasks.length" class="quadrant-empty">
            <span>暂无{{ showDone ? '' : '未完成' }}任务</span>
          </div>
        </div>
      </section>
      <aside v-if="detail" class="quadrant-detail" aria-label="任务详情" :style="{ gridColumn: detail.column }">
        <ProjectChecklistView v-model:detail-id="detail.id" :state-key="viewScope() + ':detail'"
          :items="tasks" :context-items="detailItems" :item-refs="itemRefs ?? {}" :show-done="showDone"
          hide-groups :collapsed="[]" query="" @close-detail="closeDetail" />
      </aside>
    </div>
    <SettingsDialogShell v-if="editingRule!==null" title="编辑象限" width="560px" height="auto" @close="editingRule=null">
 <form class="rule-form" @submit.prevent="saveRule">
 <label>名称<input v-model="draftRule.name" maxlength="40" required /></label>
 <div class="rule-field"><span>清单</span><TaskFilterSelect v-model="draftRule.projects" label="象限项目" :options="[{value:'',label:'收集箱'},...data.projects.map(p=>({value:p.id,label:p.name}))]" /></div>
 <div class="rule-field"><span>标签</span><TaskFilterSelect v-model="draftRule.tags" label="象限标签" :options="(tagOptions ?? labels.catalog).map(tag=>({value:tag,label:tag}))" /></div>
 <label>标签匹配<select v-model="draftRule.tagMode"><option value="any">包含任一</option><option value="all">包含全部</option><option value="none">无标签</option></select></label>
 <label>日期<select v-model="draftRule.date"><option value="all">所有</option><option value="today">今天</option><option value="tomorrow">明天</option><option value="week">最近 7 天</option><option value="overdue">已逾期</option><option value="undated">无日期</option></select></label>
 <div class="rule-field rule-priorities" role="group" aria-label="优先级"><span>优先级</span><div><label v-for="q in TASK_QUADRANTS" :key="q.priority"><input v-model="draftRule.priorities" type="checkbox" :value="q.priority" />{{ q.priority }}</label></div></div>
 <p>清单、标签、优先级留空表示所有；日期匹配执行安排或截止日期。</p>
 <footer><button type="button" @click="resetRule">恢复默认</button><button type="button" @click="editingRule=null">取消</button><button type="submit">保存</button></footer>
 </form></SettingsDialogShell><TaskContextMenu ref="contextMenu" :item-refs="itemRefs" />
  </div>
</template>

<style scoped>
.context-only { opacity:.65; }
.rule-form { padding:var(--wao-space-3); display:grid; gap:var(--wao-space-2); font-family:var(--wao-font); font-size:var(--wao-font-body); line-height:1.5; font-weight:400; }
.rule-form>label,.rule-field { display:grid; grid-template-columns:80px minmax(0,1fr); align-items:center; gap:var(--wao-space-2); }
.rule-form input:not([type=checkbox]),.rule-form select { min-width:0; padding:var(--wao-space-1); border:1px solid var(--wao-line-control); border-radius:var(--wao-radius-control); background:var(--wao-bg-card); color:var(--wao-text); font:inherit; }
.rule-priorities>div { border:0; display:flex; flex-wrap:wrap; gap:var(--wao-space-1); padding:0; margin:0; }
.rule-priorities label { display:flex; align-items:center; gap:var(--wao-space-1); min-height:34px; padding:6px var(--wao-space-1); border-radius:var(--wao-radius-control); cursor:pointer; }
.rule-priorities label:has(input:checked) { color:var(--wao-primary-text); background:var(--wao-primary-soft); }
.rule-form>p { margin:0; color:var(--wao-text-3); font-size:var(--wao-font-caption); }
.rule-form input[type=checkbox] { accent-color:var(--wao-primary); }
.rule-form footer { display:flex; justify-content:flex-end; gap:var(--wao-space-2); }
.rule-form footer button { padding:var(--wao-space-1) var(--wao-space-2); border:1px solid var(--wao-line-control); border-radius:var(--wao-radius-control); background:var(--wao-bg-card); color:var(--wao-text); font:inherit; cursor:pointer; }
.rule-form footer button[type=submit] { background:var(--wao-primary); border-color:var(--wao-primary); color:var(--wao-on-primary); }
.rule-form footer button:first-child { margin-right:auto; border-color:transparent; color:var(--wao-primary-text); }
.rule-form footer { border-top:1px solid var(--wao-line); padding-top:var(--wao-space-2); flex-wrap:wrap; }
.rule-form button:focus-visible { outline:2px solid var(--wao-primary); outline-offset:2px; }
@media(max-width:600px) { .rule-form {padding:var(--wao-space-2);} .rule-form>label,.rule-field {grid-template-columns:64px minmax(0,1fr);gap:var(--wao-space-1);} }

.quadrant-parent { min-width: 0; max-width: 100%; border: 0; padding: 0; background: transparent; color: var(--wao-text-3); font-size: inherit; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.quadrant-task:focus-visible { outline: 1.5px solid var(--wao-primary); outline-offset: -1.5px; }
.quadrant-task.selected:focus-visible { outline-color: var(--wao-primary-line); }
.quadrant-more { flex: none; width: 26px; height: 26px; padding: 0; border: 0; border-radius: var(--wao-radius-control); background: transparent; color: var(--wao-text-2); }
.quadrant-more:hover, .quadrant-more:focus-visible { background: var(--wao-bg-hover); }
.quadrant-task.order-before { box-shadow: inset 0 2px var(--wao-primary); }
.quadrant-task.order-after { box-shadow: inset 0 -2px var(--wao-primary); }
.quadrant-view { container: quadrant-view / inline-size; display: flex; flex-direction: column; flex: 1; min-height: 0; min-width: 0; }
.quadrant-toolbar { flex-shrink:0; display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 20px; margin: 0 0 6px; font-size: var(--wao-font-caption); color: var(--wao-text-weak); }
.quadrant-toolbar:not(:has(*)) { display:none; }
.quadrant-toolbar > span { display: inline-flex; align-items: center; gap: 6px; }
button, select { font: inherit; color: var(--wao-text); }
button { cursor: pointer; }
button:disabled { opacity: .5; cursor: wait; }
button:focus-visible { outline: 2px solid var(--wao-primary); outline-offset: 2px; }
.quadrant-toolbar button, .quadrant-save button, .quadrant-empty button { border: 0; border-radius: var(--wao-radius-control); background: transparent; padding: 5px 6px; color: var(--wao-text-3); }
.quadrant-toolbar button:hover, .quadrant-empty button:hover { background: var(--wao-bg-hover); color: var(--wao-text); }
.quadrants { display: grid; flex: 1; min-height: 0; grid-template-columns: repeat(2, minmax(0, 1fr)); grid-template-rows: repeat(2, minmax(0, 1fr)); gap: 10px; }
.quadrants.expanded { grid-template-rows: minmax(0, 1fr); }
.quadrants.expanded:not(.inspecting) { grid-template-columns: minmax(0, 1fr); }
.quadrant-detail {
  grid-row: 1 / -1; min-height: 0; min-width: 0; overflow: hidden;
  border: 1px solid var(--wao-line); border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
}
@container quadrant-view (max-width: 639px) {
  .quadrants.inspecting { display: flex; flex-direction: column; }
  .quadrants.inspecting .quadrant { display: none; }
  .quadrant-detail { flex: 1; }
}
.quadrant { display: flex; flex-direction: column; min-width: 0; min-height: 0; border: 1px solid var(--wao-line); border-radius: var(--wao-radius-card); background: var(--wao-bg-card); overflow: hidden; transition: border-color .15s, background-color .15s; }
.quadrant.drop-target { border-color: var(--quadrant-color); outline: 1px solid var(--quadrant-color); outline-offset: -2px; background: color-mix(in srgb, var(--quadrant-color) 4%, var(--wao-bg-card)); }
.quadrant.cross-drop-target > header { background: color-mix(in srgb, var(--quadrant-color) 7%, var(--wao-bg-card)); }
.quadrant-drop-hint {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  margin: 0 0 6px;
  padding: 6px 10px;
  border: 1px dashed var(--quadrant-color);
  border-radius: var(--wao-radius-control);
  background: color-mix(in srgb, var(--quadrant-color) 8%, var(--wao-bg-card));
  color: var(--wao-text);
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
  pointer-events: none;
}
.quadrant-drop-hint i {
  color: var(--quadrant-color);
  font-size: var(--wao-font-body);
}
header { display: flex; align-items: center; gap: 8px; flex-shrink: 0; min-height: 42px; padding: 6px 12px; background: var(--wao-bg-card); border-bottom: 1px solid var(--wao-divider); }
.quadrant-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--quadrant-color); flex-shrink: 0; }
h2 { margin: 0; font-size: var(--wao-font-body); font-weight: var(--wao-weight-heading); color: var(--wao-text); }
.quadrant-count { font-size: var(--wao-font-caption); font-variant-numeric: tabular-nums; color: var(--wao-text-3); padding: 1px 7px; border-radius: var(--wao-radius-pill); background: var(--wao-bg-sub-2); }
.quadrant-actions { display: flex; gap: 2px; margin-left: auto; }
.quadrant-actions button { display: grid; place-items: center; width: 28px; height: 28px; padding: 0; border: 0; border-radius: var(--wao-radius-control); background: transparent; color: var(--wao-text-3); font-size: var(--wao-font-card-title); }
.quadrant-actions button:hover { background: var(--wao-bg-hover); color: var(--wao-text); }
.quadrant-list { container-type: inline-size; flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 6px 8px; scrollbar-width: thin; }
.quadrant-task {
  --sub-step: 20px;
  --sub-indent: min(calc(var(--sub-depth, 0) * var(--sub-step)), 30%);
  position: relative;
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  padding: 5px 6px;
  border-radius: var(--wao-radius-control);
  transition: background-color 0.12s ease;
}
.quadrant-task::after {
  content: '';
  position: absolute;
  left: 36px;
  right: 8px;
  bottom: 0;
  height: 1px;
  background: var(--wao-divider);
  pointer-events: none;
}
.quadrant-task:last-child::after,
.quadrant-task.is-expanded-parent::after,
.quadrant-task.selected::after,
.quadrant-task:hover::after {
  opacity: 0;
}
.quadrant-task:hover { background: var(--wao-bg-hover); }
.quadrant-task.selected {
  background: var(--wao-task-selected-bg);
  box-shadow: var(--wao-task-selected-shadow);
}
.quadrant-task.is-expanded-parent {
  border-bottom-left-radius: 0;
  border-bottom-right-radius: 0;
}
.quadrant-task.is-subtask {
  padding-top: 3px;
  padding-bottom: 3px;
  padding-inline-start: calc(6px + var(--sub-indent));
  border-radius: 0;
  background: var(--wao-subtask-surface);
}
.quadrant-task.is-subtask::after {
  left: calc(34px + var(--sub-indent));
  background: var(--wao-divider-2);
}
.quadrant-task.is-subtask.is-parent-selected {
  background: var(--wao-subtask-group-selected-bg);
}
.quadrant-task.is-subtask.is-last-in-family {
  border-bottom-left-radius: var(--wao-radius-control);
  border-bottom-right-radius: var(--wao-radius-control);
  margin-bottom: 3px;
}
.quadrant-task.is-subtask.is-last-in-family::after {
  opacity: 0;
}
.quadrant-task.is-subtask:hover {
  background: var(--wao-subtask-surface-hover);
}
.quadrant-task.is-subtask.selected {
  background: var(--wao-task-selected-bg);
  box-shadow: var(--wao-task-selected-shadow);
}
.parent-tree-stem {
  position: absolute;
  left: calc(17.5px + var(--sub-indent));
  top: calc(50% + 8px);
  bottom: 0;
  width: 1px;
  background: var(--wao-subtask-guide);
  pointer-events: none;
}
.quadrant-task.is-subtask .parent-tree-stem {
  top: calc(50% + 6.5px);
}
.quadrant-task.selected .parent-tree-stem {
  background: var(--wao-subtask-guide-active);
}
.subtask-guides {
  position: absolute;
  inset: 0;
  pointer-events: none;
}
.subtask-guide {
  position: absolute;
  left: calc(17.5px + min(calc(var(--guide-level, 0) * var(--sub-step)), max(0px, calc(30% - var(--sub-step)))));
  top: 0;
  bottom: 0;
  width: 1px;
  background: var(--wao-subtask-guide);
}
.subtask-guide.is-branch::after {
  content: '';
  position: absolute;
  top: 50%;
  left: 0;
  width: 8px;
  height: 1px;
  background: var(--wao-subtask-guide);
}
.subtask-guide.is-last {
  bottom: auto;
  height: 50%;
  width: 8px;
  background: transparent;
  border-left: 1px solid var(--wao-subtask-guide);
  border-bottom: 1px solid var(--wao-subtask-guide);
  border-bottom-left-radius: var(--wao-radius-checkbox);
}
.quadrant-task.is-parent-selected .subtask-guide,
.quadrant-task.is-parent-selected .subtask-guide.is-branch::after {
  background: var(--wao-subtask-guide-active);
}
.quadrant-task.is-parent-selected .subtask-guide.is-last {
  background: transparent;
  border-color: var(--wao-subtask-guide-active);
}
.quadrant-task.dragging { opacity: .45; background: var(--wao-primary-tint); }
.quadrant-task.sub-order-before::before {
  content: '';
  position: absolute;
  left: calc(10px + var(--sub-indent));
  right: 6px;
  top: 0;
  height: 2px;
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-primary);
  pointer-events: none;
  z-index: 2;
}
.quadrant-task.is-subtask.is-last-in-family.sub-order-after::after,
.quadrant-task.is-subtask.sub-order-after::after,
.quadrant-task.sub-order-after::after {
  left: calc(10px + var(--sub-indent));
  right: 6px;
  bottom: 0;
  height: 2px;
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-primary);
  opacity: 1;
  pointer-events: none;
  z-index: 2;
}
.subtask-drag-handle {
  position: absolute;
  left: calc(var(--sub-indent) - 17px);
  top: 50%;
  transform: translateY(-50%);
  display: inline-grid;
  place-items: center;
  width: 14px;
  height: 20px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  cursor: grab;
  opacity: 0;
  z-index: 1;
  transition: opacity 0.12s ease, color 0.12s ease;
}
.subtask-drag-handle:active { cursor: grabbing; }
.quadrant-task.is-subtask:is(:hover, :focus-within) .subtask-drag-handle,
.quadrant-task.is-subtask.dragging .subtask-drag-handle {
  opacity: 0.78;
}
.quadrant-task.is-subtask .subtask-drag-handle:hover {
  opacity: 1;
  color: var(--wao-primary-text);
}
@media (hover: none), (pointer: coarse) {
  .subtask-drag-handle { display: none; }
}
.quadrant-complete, .quadrant-select { display: grid; place-items: center; flex: 0 0 24px; width: 24px; height: 24px; padding: 0; border: 0; background: transparent; color: var(--quadrant-color); }
.quadrant-select { color: var(--wao-primary-text); font-size: var(--wao-task-check-size); }
.quadrant-task.is-subtask .quadrant-select { font-size: var(--wao-subtask-check-size); }
.quadrant-task-body { display: flex; align-items: center; gap: 4px; flex: 1; min-width: 0; }
.quadrant-task-body.has-error { flex-wrap: wrap; }
.quadrant-title-group { display: flex; align-items: center; gap: 4px; flex: 1 1 110px; min-width: 0; }
.quadrant-title { display: block; flex: 0 1 auto; min-width: 0; max-width: 100%; padding: 3px 0; border: 0; background: none; color: var(--wao-text); text-align: left; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; line-height: 20px; font-size: var(--wao-font-body); font-weight: 450; }
.quadrant-task.is-expanded-parent .quadrant-title { font-weight: 500; }
.quadrant-task.is-subtask .quadrant-title { font-size: var(--wao-font-help); font-weight: 400; color: var(--wao-text-2); line-height: 18px; padding: 2px 0; }
.quadrant-task.done .quadrant-title,
.quadrant-task.is-subtask.done .quadrant-title { text-decoration: line-through; color: var(--wao-text-weak); }
.quadrant-task .quadrant-title:hover,
.quadrant-task.is-subtask .quadrant-title:hover { color: var(--wao-primary-text); }
@media (hover: hover) and (pointer: fine) {
  .quadrant-task.is-subtask :deep(.add-subtask),
  .quadrant-task.is-subtask .quadrant-more {
    opacity: 0.55;
    transition: opacity 0.12s ease;
  }
  .quadrant-task.is-subtask:is(:hover, :focus-within) :deep(.add-subtask),
  .quadrant-task.is-subtask:is(:hover, :focus-within) .quadrant-more {
    opacity: 1;
  }
}
.quadrant-meta { display: flex; align-items: center; gap: 6px; flex: 0 1 auto; min-width: 0; max-width: 52%; overflow: hidden; font-size: var(--wao-font-caption); line-height: 18px; color: var(--wao-text-3); }
.quadrant-meta :deep(.row-labels) { max-width: none; flex-shrink: 0; }
.quadrant-meta :deep(.label-chip) {
  max-width: 72px;
  padding: 0 6px;
  background: var(--wao-bg-sub-2);
  border: 1px solid var(--wao-line);
  color: var(--wao-text-2);
}
.quadrant-task-body > .save-hint {
  max-width: 20%;
  padding: 0 5px;
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-bg-sub-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.quadrant-execution {
  white-space: nowrap;
  flex-shrink: 0;
  max-width: 112px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.quadrant-due { flex-shrink: 0; white-space: nowrap; }
.quadrant-project { margin-left: auto; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.quadrant-project i { margin-right: 3px; }
.quadrant-save { display: flex; align-items: center; gap: 6px; flex: none; }
.quadrant-save :deep(.hint.ok) { font-size: 0; gap: 0; }
.quadrant-save :deep(.hint.ok i) { font-size: 13px; }
.has-error .quadrant-save { flex-basis: 100%; flex-wrap: wrap; }
.has-error .quadrant-save :deep(.hint) { white-space: normal; overflow-wrap: anywhere; }
.quadrant-save button { color: var(--wao-danger-strong); font-size: var(--wao-font-body); }
.quadrant-empty { margin: 0; display: flex; min-height: 100%; align-items: center; justify-content: center; box-sizing: border-box; padding: var(--wao-space-2) var(--wao-space-1); color: var(--wao-text-3); font-size: var(--wao-font-help); }
@container (max-width: 620px) {
  .quadrant-meta:has(.row-labels) .quadrant-project,
  .quadrant-meta:has(.row-labels) .quadrant-execution { display: none; }
}
@container (max-width: 460px) {
  .quadrant-task:has(.follow-up) .quadrant-meta { display:none; }
  .quadrant-execution { display: none; }
}
@container (max-width: 360px) {
  .quadrant-task-body :deep(.follow-up) { padding-inline: 0; }
  .quadrant-task-body > .save-hint, .quadrant-meta { display: none; }
}
@container (max-width: 235px) {
  .quadrant-task { flex-wrap: wrap; justify-content: flex-end; }
  .quadrant-task-body { display: contents; }
  .quadrant-title-group { flex-basis: calc(100% - 56px); }
  .quadrant-task-body :deep(.comment-entry:has(.follow-up) .quick-comment) { display:none; }
  .quadrant-task-body :deep(.follow-up) { min-height:32px; }
  .quadrant-task :deep(.add-subtask) { width:32px; }
  .quadrant-task :deep(.quick-comment) { width:32px; }
}
@media (max-width: 760px) {
  .quadrant-view { min-height: 0; }
  .quadrants { gap: 7px; }
  header { gap: 4px; padding: 5px 7px; flex-wrap: wrap; }
  h2 { font-size: var(--wao-font-body); }
  .quadrant-actions { width: 100%; justify-content: flex-end; }
  .quadrant-actions button { width: 30px; height: 28px; }
  .quadrant-list { padding: 3px; }
  .quadrant-task { gap: 2px; }
  .quadrant-complete, .quadrant-select { flex-basis: 24px; min-height: 32px; }
  .quadrant-title { font-size: var(--wao-font-body); line-height: 24px; }
  .quadrant-meta, .quadrant-task-body > .save-hint { display:none; }
  .quadrants.expanded .quadrant-meta, .quadrants.expanded .quadrant-task-body > .save-hint { display:flex; }
  .quadrant-project { margin-left: 0; }
  .quadrant-due { display: none; }
  .quadrants.expanded .quadrant-meta { max-width: 40%; }
  .quadrants.expanded .quadrant-due { display: inline; }
  .quadrant-task-body { gap: 3px; }
  .quadrant-task { min-height: 44px; }
  .quadrant-more { width: 24px; min-height: 32px; }
  .quadrant-toolbar { font-size: var(--wao-font-caption); }
  .quadrant-toolbar button { min-height: 34px; }
  .quadrants.expanded header { flex-wrap: nowrap; }
  .quadrants.expanded .quadrant-actions { width: auto; }
}
@media (max-width: 640px) {
  .quadrants {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: none;
    grid-auto-rows: auto;
    align-content: start;
    overflow-y: auto;
    gap: 10px;
    padding-bottom: var(--wao-space-4);
  }
  .quadrant {
    min-height: 132px;
    overflow: visible;
    flex-shrink: 0;
  }
  .quadrant > header {
    padding: 6px 10px;
    gap: 6px;
    flex-wrap: nowrap;
  }
  .quadrant-actions {
    width: auto;
  }
  .quadrant-list {
    padding: 6px 8px;
    max-height: 360px;
  }
  .quadrant-task {
    gap: 5px;
    padding: 5px 6px;
  }
  .quadrant-meta {
    display: flex;
    max-width: 54%;
  }
  .quadrant-meta :deep(.row-labels) {
    min-width: 0;
    flex: 0 1 auto;
    overflow: hidden;
  }
  .quadrant-meta :deep(.label-chip) {
    max-width: 60px;
    flex: 0 1 auto;
  }
  .quadrant-due {
    display: inline;
    flex-shrink: 0;
  }
}
@container quadrant-view (min-width: 640px) {
  .quadrant-actions { width: auto; }
}
</style>
