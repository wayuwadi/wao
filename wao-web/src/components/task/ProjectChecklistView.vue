<script setup lang="ts">
import { vScrollIndicator } from '@/utils/scrollbar'
import TaskAlarmButton from './TaskAlarmButton.vue'
import TaskTimelineTrack from './TaskTimelineTrack.vue'
import TaskFollowUpLabel from './TaskFollowUpLabel.vue'
import TaskRowLabels from './TaskRowLabels.vue'
import TaskHashLabels from './TaskHashLabels.vue'
import { deadlineFeedback } from '@/composables/taskChangeFeedback'
import { useTaskPinsStore } from '@/stores/taskPins'
import { DOCUMENT_EDITOR_FEATURES } from '@/config/documentEditor'
import { useTaskEditorUpload } from '@/composables/taskEditorUpload'
const uploadEditorFile = useTaskEditorUpload()
import { useTaskViewMemory, useTaskScrollMemory } from '@/composables/taskViewMemory'
import { useInputComposition } from '@/composables/inputComposition'
import { useOverlayDismiss } from '@/composables/overlayDismiss'
import { usePageVisibility } from '@/composables/pageVisibility'
import { useIsMobile } from '@/composables/viewport'
import type { TodoPalette } from '@/utils/todoAppearance'
import { computed, defineAsyncComponent, getCurrentInstance, nextTick, onMounted, onBeforeUnmount, ref, watch } from 'vue'
import { useMemberPreference } from '@/composables/memberPreference'
import { useSessionStore } from '@/stores/session'
import { isTaskFinished } from '@/utils/projectCompletion'
import TaskLabelEditor from '@/components/task/TaskLabelEditor.vue'
import CellMenu from '@/components/task/CellMenu.vue'
import TaskProgressCircle from './TaskProgressCircle.vue'
import TaskBranchToggle from './TaskBranchToggle.vue'
import { TASK_MENU_STATUSES, taskProgressStatus, PROJECT_PRIORITY_COLORS, PROJECT_PRIORITY_LABELS, projectStatusLabel } from '@/utils/projectStatusPresentation'
import { SELECTABLE_TASK_STATUSES } from '@/config/features'
import type { Task, TaskStatus, Priority } from '@/types'
import { useDataStore } from '@/stores/data'
import { useProjectItemActions } from '@/composables/projectItemActions'
import { toast } from '@/composables/toast'
import { taskHierarchyDrop } from '@/utils/taskDrop'
import { useSubtaskDragReorder } from '@/composables/subtaskDragReorder'
import { taskTreeRows, annotateTreeRows, countTreeBranchStats } from '@/utils/taskHierarchy'
import { subItemKey, withProjectAncestors, type ProjectItemRefs } from '@/utils/projectWorkItems'
import { searchProjectTasks } from '@/utils/projectTaskSearch'
import { plainPreview } from '@/utils/plainPreview'
import WaoCard from '@/components/ui/WaoCard.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import TaskContextMenu from './TaskContextMenu.vue'
import SaveHint from '@/components/ui/SaveHint.vue'
import TaskDocuments from '@/components/task/TaskDocuments.vue'
import TaskComments from '@/components/task/TaskComments.vue'
import TaskDueDate from '@/components/task/TaskDueDate.vue'
import TaskSchedulePopover from '@/components/todo/TaskSchedulePopover.vue'
import TodoSourceMessagePill from '@/components/todo/TodoSourceMessagePill.vue'
import { deadlineInfo, shiftDay } from '@/utils/taskDeadline'
import { taskExecutionLabel } from '@/utils/taskSchedule'
import { formatTimeboxRange } from '@/utils/calendarPlanning'
import { sortTodoTasks, todoDateLabel, todoTaskDate, todoTaskGroups, todoTimelinePlacement, timelineScheduleRange, TODO_TIMELINE_DAYS, type TodoViewSettings, type TodoDisplaySettings } from '@/utils/todoViewSettings'

const descriptionHost = ref<HTMLElement | null>(null)
const checklistRouter = getCurrentInstance()?.appContext.config.globalProperties.$router as { push: (to: unknown) => Promise<unknown> | void } | undefined
function openTaskTimeboxInCalendar(task: Task) {
  if (!task.startAt || !checklistRouter) return
  void checklistRouter.push({ path: '/calendar', query: { date: task.startAt.slice(0, 10), focusTask: props.itemRefs[task.id]?.taskId ?? task.id } })
}
const outline = ref<{ text: string; level: number }[]>([])
const outlineOpen = ref(false)
const outlineAnchor = ref<HTMLElement>()
function closeOutline() { outlineOpen.value = false }
useOverlayDismiss(() => outlineOpen.value, () => {
  if (outlineAnchor.value?.contains(document.activeElement)) outlineAnchor.value.querySelector('button')?.focus()
  closeOutline()
}, event => {
  if (!outlineAnchor.value?.contains(event.target as Node)) closeOutline()
})
let outlineObserver: MutationObserver | null = null
function refreshOutline() {
  outline.value = Array.from(descriptionHost.value?.querySelectorAll('.tiptap h1, .tiptap h2, .tiptap h3, .tiptap h4') ?? []).map(node => ({ text: node.textContent?.trim() || '未命名标题', level: Number(node.tagName.slice(1)) }))
  if (!outline.value.length) closeOutline()
}
watch(descriptionHost, host => {
  outlineObserver?.disconnect()
  outlineOpen.value = false
  refreshOutline()
  if (!host) return
  outlineObserver = new MutationObserver(refreshOutline)
  outlineObserver.observe(host, { childList: true, subtree: true, characterData: true })
}, { flush: 'post' })
onBeforeUnmount(() => outlineObserver?.disconnect())
function jumpToHeading(index: number) {
  const heading = descriptionHost.value?.querySelectorAll<HTMLElement>('.tiptap h1, .tiptap h2, .tiptap h3, .tiptap h4')[index]
  const panel = descriptionHost.value?.closest<HTMLElement>('.detail-scroll')
  if (heading && panel) {
    if (panel.scrollHeight > panel.clientHeight) panel.scrollTop += heading.getBoundingClientRect().top - panel.getBoundingClientRect().top - 8
    else heading.scrollIntoView({ block: 'start' })
  }
  outlineOpen.value = false
}

const MarkdownEditor = defineAsyncComponent(() => import('@/components/ui/MarkdownEditor.vue'))
const props = defineProps<{ detailId?: string; palette?: TodoPalette; showAbandoned?: boolean; groupOverdue?: boolean; hideGroups?: boolean; hideListName?: boolean; keepScopeOnChildAdd?: boolean; stateKey?: string; selectedIds?: string[]; selectionMode?: boolean; items: Task[]; contextItems: Task[]; itemRefs: ProjectItemRefs; showDone: boolean; collapsed: string[]; query: string; busy?: boolean; disableHierarchyDrag?: boolean; allowSidebarDrop?: boolean; todoView?: TodoViewSettings; todoDisplay?: TodoDisplaySettings; todoTags?: (id:string)=>readonly string[]; sections?: { id: string; name: string; header: boolean; collapsed: boolean; itemIds: string[] }[] }>()
const emit = defineEmits<{ 'update:detailId': [id: string]; closeDetail: []; select: [id: string]; 'select-range': [ids: string[]]; toggle: [id: string]; toggleGroup: [id: string]; add: [groupId: string]; reveal: [id: string]; move: [source: string, target: string | null, side: 'before' | 'inside' | 'after']; 'sidebar-drag': [id: string, event: DragEvent] }>()
const data = useDataStore()
const pins=useTaskPinsStore()
const today = computed(() => data.today)
const overdue = (task:Task) => deadlineInfo(task.due, today.value, task.status === '已完成').overdue
const actions = useProjectItemActions(() => props.itemRefs)
const completionLocked = (id: string) => !!data.movingSubtasks || !!data.movingTask || !!data.taskConflicts[actions.sourceId(id)]
// Keep completion reversible locally before saving, so even a slow request cannot block undo.
const pendingCompletion = ref(new Set<string>())
// Only the row being completed may stay visible while its shared source saves.
const retainedCompletion = ref(new Set<string>())
watch(() => [...retainedCompletion.value].map(id => [id, data.taskSaveState(actions.sourceId(id))] as const), states => {
  for (const [id, state] of states) if (state === 'saved') retainedCompletion.value.delete(id)
})
const completionTimers = new Map<string, ReturnType<typeof setTimeout>>()
const committingCompletion = new Set<string>()
let completionQueue = Promise.resolve()
function cancelCompletion(id: string) {
  clearTimeout(completionTimers.get(id)); completionTimers.delete(id)
  pendingCompletion.value = new Set([...pendingCompletion.value].filter(key => key !== id))
}
function commitCompletion(id: string) {
  if (!pendingCompletion.value.has(id) || committingCompletion.has(id)) return
  committingCompletion.add(id)
  const member = useSessionStore().userId
  completionQueue = completionQueue.then(async () => {
    try {
    if (member !== useSessionStore().userId || !pendingCompletion.value.has(id)) return
    await data.flushTask(actions.sourceId(id))
    if (member !== useSessionStore().userId || !pendingCompletion.value.has(id)) return
    retainedCompletion.value.add(id)
    cancelCompletion(id)
    await actions.status(id, '已完成', { allowWhileSaving: true })
    if (data.taskSaveState(actions.sourceId(id)) !== 'error') retainedCompletion.value.delete(id)
    if (selectedId.value === id && data.taskSaveState(actions.sourceId(id)) === 'saved') detailOnlySelection.value = false
    cancelCompletion(id)
    } catch {
      cancelCompletion(id)
      toast('完成操作未保存，请重试', 'ri-error-warning-line')
    } finally { committingCompletion.delete(id) }
  })
  return completionQueue
}
function toggleCompletion(id: string) {
  if (pendingCompletion.value.has(id)) { cancelCompletion(id); return }
  const task = props.contextItems.find(task => task.id === id)
  if (!task || completionLocked(id)) return
  if (task.status === '已完成') { void actions.toggle(id); return }
  pendingCompletion.value = new Set([...pendingCompletion.value, id])
  completionTimers.set(id, setTimeout(() => { void commitCompletion(id) }, 3000))
}
const isComplete = (task: Task) => task.status === '已完成' || pendingCompletion.value.has(task.id)
const progressStatus = (task: Task) => isComplete(task) ? '已完成' : taskProgressStatus(task.status)
const taskPriority = (task: Task) => props.itemRefs[task.id]?.priorityUnset ? undefined : task.pr
async function setTaskStatus(id: string | undefined, status: TaskStatus) {
  if (!id || (status === '已完成' ? completionLocked(id) : actions.busy(id))) return
  const task = props.contextItems.find(task => task.id === id)
  if (!task) return
  cancelCompletion(id)
  if (taskProgressStatus(task.status) === status) return
  if (status === '已完成') { toggleCompletion(id); return }
  await actions.status(id, status)
}
watch(() => useSessionStore().userId, () => {
  retainedCompletion.value.clear()
  for (const id of [...pendingCompletion.value]) cancelCompletion(id)
}, { flush: 'sync' })
onBeforeUnmount(() => {
  for (const id of [...pendingCompletion.value]) {
    clearTimeout(completionTimers.get(id))
    void commitCompletion(id)
  }
})
const layout = ref<HTMLElement | null>(null)
const layoutWidth = ref(0)
// 嵌入象限时仅挂载详情，选择由象限管理，不读取或改写清单分栏偏好。
const embedded = props.detailId !== undefined
const split = embedded ? null : useMemberPreference('project-checklist-split-v1', raw => {
  const value = raw == null ? NaN : Number(raw)
  return Number.isFinite(value) ? Math.min(.75, Math.max(.25, value)) : .55
}, String)
const previewSplit = ref<number | null>(null)
const splitPointer = ref<number | null>(null)
const splitTarget = ref<HTMLElement | null>(null)
const isMobileViewport = useIsMobile()
const compact = computed(() => isMobileViewport.value || (layoutWidth.value > 0 && layoutWidth.value < 600))
const board = computed(() => props.todoView?.layout === 'board')
const popupDetail = computed(() => props.todoDisplay?.detail === 'popup')
const detailFullscreen = ref(false)
const mobileDetailOpen = ref(false)
const boardDetailOpen = ref(false)
const overlayDetailMode = computed(() => !embedded && !popupDetail.value && (compact.value || board.value))
const overlayDetailOpen = computed(() => overlayDetailMode.value && (compact.value ? mobileDetailOpen.value : boardDetailOpen.value))
const mobileDetailDrawer = computed(() => overlayDetailOpen.value && compact.value && !detailFullscreen.value)
const showRowSelection = computed(() => !popupDetail.value && (!overlayDetailMode.value || overlayDetailOpen.value))
const detailOverlayActive = computed(() => detailFullscreen.value || overlayDetailOpen.value)
function boundSplit(value: number) {
  const width = Math.max(1, (layoutWidth.value || 1000) - 9)
  const min = Math.min(.45, Math.max(.25, 220 / width))
  const max = Math.max(min, Math.min(.75, 1 - 280 / width))
  return Math.min(max, Math.max(min, value))
}
const splitRatio = computed(() => boundSplit(previewSplit.value ?? split?.value.value ?? .55))
const splitStyle = computed(() => (popupDetail.value || detailCollapsed.value || overlayDetailMode.value) ? { gridTemplateColumns: 'minmax(0, 1fr)' } : { gridTemplateColumns: `minmax(0, ${splitRatio.value}fr) 9px minmax(0, ${1 - splitRatio.value}fr)` })
function startSplit(event: PointerEvent) {
  if (event.button !== 0 || compact.value) return
  event.preventDefault()
  splitPointer.value = event.pointerId
  previewSplit.value = splitRatio.value
  splitTarget.value = event.currentTarget as HTMLElement
  splitTarget.value.setPointerCapture(event.pointerId)
}
function moveSplit(event: PointerEvent) {
  if (splitPointer.value !== event.pointerId || !layout.value) return
  const rect = layout.value.getBoundingClientRect()
  previewSplit.value = boundSplit((event.clientX - rect.left - 4.5) / Math.max(1, rect.width - 9))
}
function endSplit(save = true) {
  const pointer = splitPointer.value, target = splitTarget.value, ratio = previewSplit.value
  splitPointer.value = null; splitTarget.value = null
  if (pointer != null && target?.hasPointerCapture(pointer)) target.releasePointerCapture(pointer)
  if (save && ratio != null) void split?.set(ratio)
  previewSplit.value = null
}
function keySplit(event: KeyboardEvent) {
  if (event.key === 'Escape') { endSplit(false); return }
  const delta = event.shiftKey ? .05 : .02
  const next = event.key === 'ArrowLeft' ? splitRatio.value - delta : event.key === 'ArrowRight' ? splitRatio.value + delta : event.key === 'Home' ? .25 : event.key === 'End' ? .75 : null
  if (next == null) return
  event.preventDefault(); void split?.set(boundSplit(next))
}
let layoutObserver: ResizeObserver | undefined
let layoutFrame = 0
onMounted(() => {
  if (embedded || !layout.value) return
  layoutWidth.value = layout.value.getBoundingClientRect().width
  if (typeof ResizeObserver !== 'undefined') {
    layoutObserver = new ResizeObserver(entries => {
      // Changing columns can also change the observed height. Apply it after the resize pass.
      const width = entries[0]?.contentRect.width ?? 0
      if (layoutFrame) cancelAnimationFrame(layoutFrame)
      if (width === layoutWidth.value) return
      layoutFrame = requestAnimationFrame(() => {
        layoutFrame = 0
        layoutWidth.value = width
      })
    })
    layoutObserver.observe(layout.value)
  }
})
watch(() => useSessionStore().userId, () => endSplit(false))
onBeforeUnmount(() => {
  endSplit()
  layoutObserver?.disconnect()
  if (layoutFrame) cancelAnimationFrame(layoutFrame)
})
const viewMemory = embedded ? ref({ selectedId: '', detailCollapsed: false }) : useTaskViewMemory(() => props.stateKey ?? 'checklist', () => ({ selectedId: '', detailCollapsed: false }))
const selectedId = computed({
  get: () => props.detailId ?? viewMemory.value.selectedId,
  set: value => {
    if (embedded) emit('update:detailId', value)
    else viewMemory.value.selectedId = value
  },
})
const detailCollapsed = computed({ get: () => viewMemory.value.detailCollapsed, set: value => { viewMemory.value.detailCollapsed = value } })
const detailHost = ref<HTMLElement | null>(null)
const pageVisible = usePageVisibility()
function focusDetailControl(label: string) {
  void nextTick(() => layout.value?.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)?.focus({ preventScroll: true }))
}
function exitDetailFullscreen() {
  detailFullscreen.value = false
  focusDetailControl('全屏任务详情')
}
function closeOverlayDetail() {
  const wasMobile = compact.value
  mobileDetailOpen.value = false
  boardDetailOpen.value = false
  detailFullscreen.value = false
  if (selectedId.value && !wasMobile) void nextTick(() => focusRow(selectedId.value))
}
function collapseDetail() {
  endSplit(false)
  detailFullscreen.value = false
  if (overlayDetailMode.value) {
    closeOverlayDetail()
    return
  }
  detailCollapsed.value = true
  focusDetailControl('展开任务详情')
}
function expandDetail() {
  detailCollapsed.value = false
  if (overlayDetailMode.value) {
    if (compact.value) mobileDetailOpen.value = true
    else boardDetailOpen.value = true
    return
  }
  focusDetailControl('收起任务详情')
}
function enterDetailFullscreen() {
  endSplit(false)
  propertyMenu.value = null
  outlineOpen.value = false
  detailFullscreen.value = true
  void nextTick(() => detailHost.value?.querySelector<HTMLButtonElement>('[aria-label="退出任务详情全屏"]')?.focus({ preventScroll: true }))
}
const fullscreenDismiss = useOverlayDismiss(() => detailFullscreen.value, exitDetailFullscreen)
const drawerDismiss = useOverlayDismiss(() => overlayDetailOpen.value && !detailFullscreen.value, closeOverlayDetail)
watch(detailOverlayActive, (active, _, onCleanup) => {
  if (!active) return
  const previousOverflow = document.body.style.overflow
  document.body.style.overflow = 'hidden'
  onCleanup(() => { document.body.style.overflow = previousOverflow })
})
watch([() => useSessionStore().account?.accountId, () => useSessionStore().userId, () => props.stateKey, popupDetail, pageVisible, board, compact], () => {
  detailFullscreen.value = false
  mobileDetailOpen.value = false
  boardDetailOpen.value = false
})
function trapDetailFocus(event: KeyboardEvent) {
  if (!detailOverlayActive.value || !(detailFullscreen.value ? fullscreenDismiss.isTopmost() : drawerDismiss.isTopmost()) || event.defaultPrevented || event.key !== 'Tab') return
  const controls = Array.from(detailHost.value?.querySelectorAll<HTMLElement>('a[href], button, input, textarea, select, [contenteditable="true"], [tabindex]') ?? [])
    .filter(element => element.tabIndex >= 0 && !element.matches(':disabled') && element.getClientRects().length > 0)
  const first = controls[0], last = controls[controls.length - 1]
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault()
    last?.focus()
  } else if (!controls.includes(document.activeElement as HTMLElement) || (!event.shiftKey && document.activeElement === last)) {
    event.preventDefault()
    first?.focus()
  }
}
const detailOnlySelection = ref(false)
// A date edit can remove its own row from the active filter. Keep its save/retry UI
// until the server acknowledges the write, including a later retry after failure.
const pendingDateChanges = ref(new Set<string>())
watch(() => [...pendingDateChanges.value].map(id => [id, data.taskSaveState(actions.sourceId(id))] as const), states => {
  for (const [id, state] of states) if (state === 'saved') pendingDateChanges.value.delete(id)
})
watch(() => useSessionStore().userId, () => pendingDateChanges.value.clear(), { flush: 'sync' })
const matches = computed(() => {
  const itemIds=new Set(props.items.map(t=>t.id))
  const candidates = [...props.items, ...props.contextItems.filter(t => pendingDateChanges.value.has(t.id) && !itemIds.has(t.id))]
  const items = candidates.filter(t => (props.showAbandoned || t.status!=='已放弃') && ( props.query.trim() || props.showDone || !isTaskFinished(t) || pendingCompletion.value.has(t.id) || (retainedCompletion.value.has(t.id) && ['saving','error'].includes(data.taskSaveState(actions.sourceId(t.id))))))
  const found = ordered(props.query ? searchProjectTasks(items, props.query).map(hit => hit.task) : items)
  const located = detailOnlySelection.value ? props.contextItems.find(t => t.id === selectedId.value) : null
  return located && !found.some(t => t.id === located.id) ? [...found, located] : found
})
const listName = (task:Task) => task.project ? data.projectById(task.project)?.name || '未知清单' : '收集箱'
const todoMeta = computed(() => ({
  tags: props.todoTags ?? (() => []), list: listName, today: today.value,
  priorityUnset: (id: string) => !!props.itemRefs[id]?.priorityUnset,
}))
function ordered(tasks: Task[]) {
  const view = props.todoView
  return pins.sort(view ? sortTodoTasks(tasks, view.sort, view.direction, todoMeta.value) : tasks)
}
const timeline = computed(() => props.todoView?.layout === 'timeline')
const grouping = computed(() => {
  const group = props.todoView?.group ?? 'auto'
  if (group !== 'auto') return group
  return board.value ? 'status' : props.groupOverdue ? 'time' : 'none'
})
const hierarchyDrag = computed(() => !props.disableHierarchyDrag && (!props.todoView ||
  (!board.value && !timeline.value && props.todoView.sort === 'manual' && (grouping.value === 'none' || (grouping.value === 'time' && props.groupOverdue)))))
const boardStatusDrag = computed(() => board.value && grouping.value === 'status' && !props.showAbandoned)
const timelineStart = ref('')
const timelineFrom = computed(() => timelineStart.value || shiftDay(today.value, -1))
const timelineDays = computed(() => timeline.value ? Array.from({ length:TODO_TIMELINE_DAYS }, (_, i) => shiftDay(timelineFrom.value,i)) : [])
const timelineTo = computed(() => shiftDay(timelineFrom.value, TODO_TIMELINE_DAYS - 1))
const placements = computed(() => new Map(timeline.value ? matches.value.map(task => [task.id, todoTimelinePlacement(task, timelineFrom.value, timelineTo.value)]) : []))
const timelineRows = computed(() => matches.value.filter(task => {
  const placement = placements.value.get(task.id)
  return placement && (placement.execution || placement.deadline || placement.undated)
}))
const timelineHidden = computed(() => matches.value.length - timelineRows.value.length)
const focusedDay = ref('')
watch([timelineFrom, timeline, () => props.stateKey], () => { focusedDay.value = '' })
const dayTasks = computed(() => timelineDays.value.map((_, index) => {
  const col = index + 1
  return timelineRows.value.filter(task => {
    const p = placements.value.get(task.id)!
    return p.deadline === col || (p.execution && p.execution.from <= col && col < p.execution.to)
  })
}))
const timelineMatches = computed(() => focusedDay.value
  ? dayTasks.value[timelineDays.value.indexOf(focusedDay.value)] ?? [] : timelineRows.value)
const weekDay = (date: string) => '日一二三四五六'[new Date(date + 'T00:00:00Z').getUTCDay()]
async function scheduleRange(task: Task, first: string, last: string) {
  if (actions.busy(task.id)) return
  const { taskId, subId } = actions.source(task.id)
  const range = timelineScheduleRange(task, first, last)
  pendingDateChanges.value.add(task.id)
  try {
    await actions.save(task.id, () => subId
      ? data.updateSub(taskId, subId, range)
      : data.patchTask(taskId, { ...range, start: first, schedulePeriod: null }))
    if (data.taskSaveState(taskId) === 'error') throw new Error()
    pendingDateChanges.value.delete(task.id)
  } catch {
    toast('排期未保存，可在任务行重试', 'ri-error-warning-line')
  }
}
function stepTimeline(offset: number) { timelineStart.value = shiftDay(timelineFrom.value, offset * TODO_TIMELINE_DAYS) }
const shortDay = (date: string) => date.slice(5).replace('-', '/')
const expandableIds = computed(() => {
  const result = new Set<string>(), byId = new Map(props.contextItems.map(task => [task.id, task]))
  for (const task of props.contextItems) {
    if (isTaskFinished(task)) continue
    let parent = task.parentTaskId
    const seen = new Set<string>([task.id])
    while (parent && !seen.has(parent)) { seen.add(parent); result.add(parent); parent = byId.get(parent)?.parentTaskId }
  }
  return result
})
const fullTreeRows = computed(() => {
  if (props.todoView && (grouping.value !== 'none' || board.value)) return matches.value.map(task => ({ task, depth: 0 }))
  return taskTreeRows(ordered(withProjectAncestors(matches.value, props.contextItems)), [])
})
const allBranchStats = computed(() => countTreeBranchStats(fullTreeRows.value, row => isComplete(row.task)))
const rows = computed(() => {
  if (props.todoView && (grouping.value !== 'none' || board.value)) return annotateTreeRows(matches.value.map(task => ({ task, depth: 0 })))
  return annotateTreeRows(taskTreeRows(ordered(withProjectAncestors(matches.value, props.contextItems)), props.query ? [] : props.collapsed.filter(id => expandableIds.value.has(id))))
})
const dateSectionsCollapsed = ref(new Set<string>())
function treeSection(items: Task[]) {
  const ids = new Set(items.map(task => task.id))
  const tree = ordered(withProjectAncestors(items, props.contextItems))
  // An ancestor supplied as context cannot hide a match in another date/tag group.
  const expandable = new Set(tree.flatMap(task => task.parentTaskId && ids.has(task.parentTaskId) ? [task.parentTaskId] : []))
  const full = taskTreeRows(tree, [])
  const branchStats = countTreeBranchStats(full, row => isComplete(row.task))
  const visible = taskTreeRows(tree, props.query || (timeline.value && focusedDay.value) ? [] : props.collapsed.filter(id=>expandable.has(id)))
  return { count:items.length, expandable, branchStats, rows:annotateTreeRows(visible) }
}
const groupedRows = computed(() => {
  if (props.todoView) {
    const group = grouping.value
    if (timeline.value) {
      if (group === 'none') return [{ id:'all', name:'任务', header:false, collapsed:false, ...treeSection(timelineMatches.value) }]
      return todoTaskGroups(timelineMatches.value, group, todoMeta.value, props.groupOverdue).map(g => ({
        id:g.id, name:g.name, header:true, collapsed:dateSectionsCollapsed.value.has(g.id), ...treeSection(g.tasks),
      }))
    }
    if (group === 'none' && !board.value) return [{ id:'all', name:'任务', header:false, collapsed:false, rows:rows.value, count:matches.value.length, expandable:expandableIds.value, branchStats:allBranchStats.value }]
    const groups = todoTaskGroups(rows.value.map(row => row.task), group, todoMeta.value, props.groupOverdue)
    if (boardStatusDrag.value) {
      for (const status of SELECTABLE_TASK_STATUSES) {
        if (status === '已完成' && !props.showDone) continue
        if (!groups.some(g => g.id === status)) groups.push({ id:status, name:projectStatusLabel(status), tasks:[] })
      }
      const statuses: TaskStatus[] = [...SELECTABLE_TASK_STATUSES, '已放弃']
      groups.sort((a,b) => statuses.indexOf(a.id as TaskStatus) - statuses.indexOf(b.id as TaskStatus))
    }
    return groups.map(g => ({
      id:g.id, name:g.name, header:true, collapsed:!board.value && dateSectionsCollapsed.value.has(g.id),
      ...(!board.value ? treeSection(g.tasks) : { count:g.tasks.length, expandable:new Set<string>(), branchStats:new Map<string, { total: number; done: number }>(), rows:annotateTreeRows(g.tasks.map(task=>({task,depth:0}))) }),
    }))
  }
  if (props.groupOverdue) {
    return [
      { id:'overdue', name:'已过期', items:matches.value.filter(task=>overdue(task)>0) },
      { id:'today', name:'今天', items:matches.value.filter(task=>overdue(task)===0) },
    ].filter(section=>section.items.length).map(({ items, ...section }) => {
      return { ...section, header:true, collapsed:dateSectionsCollapsed.value.has(section.id), ...treeSection(items) }
    })
  }
  return (props.sections ?? [{ id:'__all', name:'', header:false, collapsed:false, itemIds:props.contextItems.map(t=>t.id) }]).map(section=>{
    const sectionRows = annotateTreeRows(rows.value.filter(row=>section.itemIds.includes(row.task.id)))
    return {...section, rows:sectionRows, count:sectionRows.length, expandable:expandableIds.value, branchStats:allBranchStats.value}
  })
})
const parentById = computed(() => new Map(props.contextItems.map(task => [task.id, task.parentTaskId ?? null])))
function isAncestorSelected(taskId: string, depth: number) {
  if (depth <= 0 || popupDetail.value || !selectedId.value) return false
  let cur = parentById.value.get(taskId) ?? null
  const seen = new Set<string>([taskId])
  while (cur && !seen.has(cur)) {
    if (cur === selectedId.value) return true
    seen.add(cur)
    cur = parentById.value.get(cur) ?? null
  }
  return false
}
const displayedRows = computed(() => groupedRows.value.flatMap(section => section.rows))
const lastSelectedId = ref<string | null>(null)
watch(() => props.selectionMode, active => { if (!active) lastSelectedId.value = null })
watch(() => props.selectedIds?.length ?? 0, count => { if (!count) lastSelectedId.value = null })
function onSelectionCheckboxClick(id: string, event: MouseEvent) {
  const selectableIds = groupedRows.value
    .filter(section => !section.collapsed)
    .flatMap(section => section.rows.map(row => row.task.id))
    .filter(itemId => matchedIds.value.has(itemId))
  if (event.shiftKey && lastSelectedId.value) {
    const start = selectableIds.indexOf(lastSelectedId.value)
    const end = selectableIds.indexOf(id)
    if (start !== -1 && end !== -1) {
      const [from, to] = start <= end ? [start, end] : [end, start]
      emit('select-range', selectableIds.slice(from, to + 1))
      lastSelectedId.value = id
      return
    }
  }
  lastSelectedId.value = id
  emit('select', id)
}
function toggleSection(id:string) {
  if(!props.todoView && !props.groupOverdue){emit('toggleGroup',id);return}
  if(dateSectionsCollapsed.value.has(id))dateSectionsCollapsed.value.delete(id);else dateSectionsCollapsed.value.add(id)
}
const displayDate = (task:Task) => props.todoView ? todoTaskDate(task) : task.due
const relativeDate = (task:Task) => todoDateLabel(displayDate(task), today.value, props.todoDisplay?.date ?? 'time')
const canDragStatus = (task: Task) => boardStatusDrag.value && task.workItemType !== 'note' && !actions.busy(task.id) && !pendingCompletion.value.has(task.id)
const matchedIds = computed(() => new Set(matches.value.map(task => task.id)))
const canDragSidebar = (id: string) => props.allowSidebarDrop && !props.selectionMode
  && matchedIds.value.has(id) && !actions.busy(id) && !pendingCompletion.value.has(id)

const dragging = ref<string | null>(null)
const over = ref<{ id: string; side: 'before' | 'inside' | 'after' } | null>(null)
function startDrag(task: Task, event: DragEvent) {
  const local = hierarchyDrag.value || canDragStatus(task)
  const sidebar = canDragSidebar(task.id)
  if (props.busy || (!local && !sidebar)) { event.preventDefault(); return }
  dragging.value = local ? task.id : null
  event.dataTransfer?.setData('text/plain', task.id)
  if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'
  if (sidebar) emit('sidebar-drag', task.id, event)
}
function drop(target: string | null, event: DragEvent) {
  if (dragging.value && !props.busy && hierarchyDrag.value) emit('move', dragging.value, target, target ? taskHierarchyDrop(event) : 'inside')
  dragging.value = null; over.value = null
}
const boardDrop = ref<string>()
function boardDropAllowed(section: string) {
  const item = props.items.find(task => task.id === dragging.value)
  return !!item && canDragStatus(item) && SELECTABLE_TASK_STATUSES.includes(section as TaskStatus) && taskProgressStatus(item.status) !== section
    && ['待办','进行中','待验证','已完成'].includes(section)
}
function overBoard(event: DragEvent, section: string) {
  if (!boardDropAllowed(section)) return
  event.preventDefault(); boardDrop.value = section
}
function dropBoard(event: DragEvent, section: string) {
  if (!boardDropAllowed(section)) return
  event.preventDefault()
  const id = dragging.value
  dragging.value = null; boardDrop.value = undefined
  void setTaskStatus(id ?? undefined, section as TaskStatus)
}
function openRow(id: string) {
  detailCollapsed.value = false
  detailOnlySelection.value = false; selectedId.value = id
  if (popupDetail.value) actions.open(id)
  else if (overlayDetailMode.value) {
    if (compact.value) mobileDetailOpen.value = true
    else boardDetailOpen.value = true
  }
}
if (!embedded) watch(displayedRows, (value, previous) => {
  if (!value.length && data.taskLoadState !== 'loaded') return
  if (detailOnlySelection.value && props.contextItems.some(t => t.id === selectedId.value)) return
  const visibleMatches = value.filter(row => matches.value.some(t => t.id === row.task.id))
  const selectableRows = props.todoView || props.groupOverdue ? value : visibleMatches
  if (!selectableRows.some(row => row.task.id === selectedId.value)) {
    const at=Math.max(0,previous?.findIndex(row=>row.task.id===selectedId.value)??0)
    const hadFocus=document.activeElement instanceof HTMLElement && !!document.activeElement.closest('.checklist-row')
    const candidates=visibleMatches.length?visibleMatches:value
    selectedId.value=candidates[Math.min(at,candidates.length-1)]?.task.id??''
    if(hadFocus)void nextTick(()=>focusRow(selectedId.value))
  }
}, { immediate: true })
const rememberScroll = useTaskScrollMemory(layout, () => `${props.stateKey ?? 'checklist'}:scroll`, () => embedded ? selectedId.value : `${displayedRows.value.length}:${selectedId.value}`)
const selected = computed(() => props.contextItems.find(t => t.id === selectedId.value))
watch(selected, task => { if (!task) detailFullscreen.value = false })
const source = computed(() => actions.source(selectedId.value))
const propertyMenu = ref<'status' | 'priority' | null>(null)
const priorityAnchor = ref<HTMLElement | null>(null)
const priorities: Priority[] = ['P0', 'P1', 'P2', 'P3']
const priorityColor = (task: Task) => PROJECT_PRIORITY_COLORS[taskPriority(task) ?? 'P3']
const directChildren = computed(() => {
  const sortGroup = (group: Task[]) => {
    if (group.length < 2 || !group.some(t => typeof t.sortOrder === 'number' && Number.isFinite(t.sortOrder))) return group
    return [...group].sort((a, b) => {
      const ao = typeof a.sortOrder === 'number' && Number.isFinite(a.sortOrder) ? a.sortOrder : Infinity
      const bo = typeof b.sortOrder === 'number' && Number.isFinite(b.sortOrder) ? b.sortOrder : Infinity
      return ao - bo
    })
  }
  const pending: Task[] = [], completed: Task[] = []
  for (const task of props.contextItems) {
    if (task.parentTaskId !== selectedId.value) continue
    if (isComplete(task)) completed.push(task)
    else pending.push(task)
  }
  return sortGroup(pending).concat(sortGroup(completed))
})
const hasChildren = computed(() => directChildren.value.length > 0)
const detailSubtaskDrag = useSubtaskDragReorder({
  refs: () => props.itemRefs,
  siblingKeys: () => directChildren.value.map(child => child.id),
  disabled: (id) => !!props.busy || actions.busy(id),
})
function isListReorderableSubtask(task: Task, depth: number) {
  if (board.value || timeline.value || !hierarchyDrag.value || depth <= 0 || props.busy || actions.busy(task.id)) return false
  const parentId = task.parentTaskId
  if (!parentId) return false
  let count = 0
  for (const row of displayedRows.value) {
    if (row.task.parentTaskId === parentId && ++count > 1) return true
  }
  return false
}
async function selectChild(id: string, reveal = true) {
  detailOnlySelection.value = true; selectedId.value = id
  if (embedded) return nextTick()
  if (reveal) emit('reveal', id)
  let parentId = props.contextItems.find(task => task.id === id)?.parentTaskId
  const seen = new Set<string>()
  while (parentId && !seen.has(parentId)) {
    seen.add(parentId)
    if (props.collapsed.includes(parentId)) emit('toggle', parentId)
    parentId = props.contextItems.find(task => task.id === parentId)?.parentTaskId
  }
  await nextTick()
  for (const section of props.sections ?? []) if (section.collapsed && section.itemIds.includes(id)) emit('toggleGroup', section.id)
  await nextTick()
  const row = Array.from(layout.value?.querySelectorAll<HTMLElement>('.checklist-row') ?? []).find(row => row.dataset.taskId === id)
  row?.scrollIntoView?.({ block:'nearest', behavior:'smooth' })
}
async function changePriority(priority: Priority | undefined) {
  propertyMenu.value = null
  if (selected.value) await actions.priority(selected.value.id, priority)
}
watch(() => props.query, () => { detailOnlySelection.value = false })
const statusAnchor = ref<HTMLElement | null>(null)
const titleField = ref<HTMLTextAreaElement>()
const labelEditor = ref<InstanceType<typeof TaskLabelEditor>>()
watch(selectedId, () => { propertyMenu.value = null })
async function changeStatus(status: TaskStatus) {
  propertyMenu.value = null
  await setTaskStatus(selected.value?.id, status)
}
const description = computed({
  get: () => source.value.subId ? data.subById(source.value.taskId, source.value.subId)?.desc ?? '' : data.taskById(source.value.taskId)?.desc ?? '',
  set: desc => {
    if (!selected.value) return
    const { taskId, subId } = source.value
    if (subId) data.updateSub(taskId, subId, { desc })
    else data.patchTask(taskId, { desc })
  },
})
async function changeDue(due:string, id = selectedId.value) {
  if (!id || actions.busy(id)) return
  const { taskId, subId } = actions.source(id)
  const before=subId?data.subById(taskId,subId)?.due:data.taskById(taskId)?.due
  pendingDateChanges.value.add(id)
  try {
    await actions.save(id, () => subId ? data.updateSub(taskId, subId, { due }) : data.patchTask(taskId, { due }))
    if (data.taskSaveState(taskId) === 'saved') { pendingDateChanges.value.delete(id); deadlineFeedback([{taskId,subId,before,after:due}]) }
  } catch {
    toast('日期未保存，请重试', 'ri-error-warning-line')
  }
}
const taskTitle = computed(() => source.value.subId
  ? data.subById(source.value.taskId, source.value.subId)?.text ?? ''
  : data.taskById(source.value.taskId)?.title ?? '')
const titleDraft = ref('')
const titleComposition = useInputComposition(), childComposition = useInputComposition()
watch(selectedId, () => { titleComposition.end(); childComposition.end() })
watch([selectedId, taskTitle], ([nextId, nextTitle], previous) => {
  const selectionChanged = !previous || nextId !== previous[0]
  if (selectionChanged || !titleField.value || document.activeElement !== titleField.value) {
    titleDraft.value = nextTitle
  }
}, { immediate:true })
function editTitle(event: Event) {
  const field = event.target as HTMLTextAreaElement
  const title = field.value.replace(/[\r\n]+/g, ' ')
  if (field.value !== title) field.value = title
  titleDraft.value = title
  if (!title.trim() || !selected.value) return
  detailOnlySelection.value = true
  const { taskId, subId } = source.value
  if (subId) data.updateSub(taskId, subId, { text:title })
  else data.patchTask(taskId, { title })
}
function finishTitle() {
  if (!titleDraft.value.trim()) titleDraft.value = taskTitle.value
  void data.flushTask(source.value.taskId)
}
function titleKey(event: KeyboardEvent) {
  if (titleComposition.guard(event)) return
  if (event.key === 'Enter') { event.preventDefault(); (event.target as HTMLTextAreaElement).blur() }
}
const saveState = computed(() => data.taskSaveState(source.value.taskId))
function taskDescPreview(desc?: string): string {
  return plainPreview(desc, 200)
}
const contextMenu = ref<InstanceType<typeof TaskContextMenu> | null>(null)
const deleteTarget = ref<{ id: string; taskId: string; subId?: string; title: string } | null>(null)
const deleting = ref(false)
const deleteError = ref('')
const deleteBusy = computed(() => deleting.value || props.busy || data.movingTask || data.movingSubtasks || !!deleteTarget.value && data.taskSaveState(deleteTarget.value.taskId) === 'saving')
watch(() => useSessionStore().userId, () => { deleteTarget.value = null; deleteError.value = '' }, { flush: 'sync' })
function requestDelete(id: string, title: string) {
  if (deleting.value || props.busy || actions.busy(id)) return
  deleteTarget.value = { id, ...actions.source(id), title }
  deleteError.value = ''
}
async function confirmDelete() {
  const target = deleteTarget.value
  if (!target || deleteBusy.value) return
  const member = useSessionStore().userId
  deleting.value = true
  deleteError.value = ''
  // Completion is delayed locally. Do not let its timer write the item being deleted.
  for (const id of [...pendingCompletion.value]) {
    if (id === target.id || !target.subId && actions.sourceId(id) === target.taskId) cancelCompletion(id)
  }
  try {
    if (target.subId) {
      if (!data.taskById(target.taskId)) throw new Error('任务已不存在，请刷新列表。')
      if (data.subById(target.taskId, target.subId)) data.removeSub(target.taskId, target.subId)
      await data.flushTask(target.taskId)
      if (data.taskSaveState(target.taskId) === 'error' || data.apiLive && data.taskSaveState(target.taskId) !== 'saved') {
        throw new Error('子任务删除尚未保存，本机修改已保留，请重试或查看保存问题。')
      }
    } else if (!(await data.deleteTask(target.taskId))) {
      throw new Error('删除失败，任务已保留，请重试。')
    }
    if (member !== useSessionStore().userId || deleteTarget.value !== target) return
    retainedCompletion.value.delete(target.id)
    deleteTarget.value = null
    toast(`已删除${target.subId ? '子任务' : '任务'}「${target.title}」`, 'ri-delete-bin-line')
  } catch (error) {
    if (member === useSessionStore().userId && deleteTarget.value === target) deleteError.value = error instanceof Error ? error.message : '删除失败，请重试。'
  } finally { deleting.value = false }
}
const addingChild = ref(false)
const childDraft = ref('')
const childDraftError = ref('')
const childInput = ref<HTMLInputElement | null>(null)
const childDraftKey = computed(() => `wao-inline-sub:${useSessionStore().userId}:${source.value.taskId}${source.value.subId ? `:${source.value.subId}` : ''}`)
const canAddChild = computed(() => !!selected.value && selected.value.workItemType !== 'note' && selected.value.status !== '已放弃')
const childBlocked = computed(() => !!props.busy || data.movingTask || data.movingSubtasks)
watch([selectedId, () => useSessionStore().userId, canAddChild], () => {
  addingChild.value = canAddChild.value
  childDraft.value = ''
  childDraftError.value = ''
  contextMenu.value?.close()
  if (addingChild.value) {
    try { childDraft.value = localStorage.getItem(childDraftKey.value) || '' }
    catch { childDraftError.value = '本机草稿无法读取，请保持页面打开' }
  }
}, { flush: 'sync', immediate: true })
watch(saveState, state => {
  if (state === 'saved' && childDraftError.value.startsWith('子任务已保留')) childDraftError.value = ''
})
async function startChild(id: string) {
  if (childBlocked.value || !props.contextItems.some(t => t.id === id)) return
  detailCollapsed.value = false
  if (overlayDetailMode.value) {
    if (compact.value) mobileDetailOpen.value = true
    else boardDetailOpen.value = true
  }
  const member = useSessionStore().userId
  if (selectedId.value !== id) await selectChild(id, !props.keepScopeOnChildAdd)
  if (member !== useSessionStore().userId || selectedId.value !== id) return
  addingChild.value = true
  childDraftError.value = ''
  try { childDraft.value = localStorage.getItem(childDraftKey.value) || '' }
  catch { childDraftError.value = '本机草稿无法读取，请保持页面打开' }
  await nextTick()
  childInput.value?.focus()
  childInput.value?.scrollIntoView?.({ block: 'nearest' })
}
function storeChildDraft(event: Event) {
  childDraft.value = (event.target as HTMLInputElement).value
  try {
    if (childDraft.value) localStorage.setItem(childDraftKey.value, childDraft.value)
    else localStorage.removeItem(childDraftKey.value)
    childDraftError.value = ''
  } catch { childDraftError.value = '草稿无法写入本机，请保持页面打开' }
}
async function addChild() {
  const parentId = selectedId.value
  const session = useSessionStore(), member = session.userId, account = session.account?.accountId
  if (!addingChild.value || !canAddChild.value || !childDraft.value.trim() || childBlocked.value || childComposition.active()) return
  const sameContext = () => member === session.userId && account === session.account?.accountId && selectedId.value === parentId
  const form = childInput.value?.form, restoreInput = !!form?.contains(document.activeElement)
  const { taskId, subId } = source.value
  const id = data.addSub(taskId, childDraft.value, subId)
  if (!id) { childDraftError.value = '未能添加子任务，请稍后重试'; return }
  childDraft.value = ''
  try { localStorage.removeItem(childDraftKey.value) }
  catch { childDraftError.value = '子任务已添加，本机输入草稿未能清除' }
  if (props.collapsed.includes(parentId)) emit('toggle', parentId)
  if (!props.keepScopeOnChildAdd) emit('reveal', subItemKey(taskId, id))
  try {
    await data.flushTask(taskId)
    if (sameContext() && data.taskSaveState(taskId) === 'error') {
      childDraftError.value = '子任务已保留在任务草稿中，保存失败，请重试保存。'
    }
  }
  catch { if (sameContext()) toast('子任务尚未保存，已保留草稿，请查看保存问题', 'ri-error-warning-line') }
  await nextTick()
  if (sameContext() && addingChild.value && restoreInput && (document.activeElement === document.body || form?.contains(document.activeElement))) childInput.value?.focus({ preventScroll: true })
}
function childKey(event: KeyboardEvent) {
  if (childComposition.guard(event)) return
  if (event.key === 'Enter') {
    event.preventDefault()
    void addChild()
  }
}
function rowKey(event: KeyboardEvent, id:string) {
  const target=event.target as HTMLElement
  if(event.isComposing || target.closest('input,textarea,select,[contenteditable="true"]'))return
  if(event.key==='ArrowDown'||event.key==='ArrowUp'||event.key==='Home'||event.key==='End'){
    if(event.altKey||event.ctrlKey||event.metaKey)return
    const list=[...new Set(groupedRows.value.filter(s=>!s.collapsed).flatMap(s=>s.rows.map(r=>r.task.id)))]
    const at=list.indexOf(id), next=event.key==='Home'?0:event.key==='End'?list.length-1:Math.min(list.length-1,Math.max(0,at+(event.key==='ArrowDown'?1:-1)))
    if(list[next]) {event.preventDefault();event.stopPropagation();selectedId.value=list[next]!;void nextTick(()=>focusRow(list[next]!))}
    return
  }
  if(event.key==='Enter'&&!event.ctrlKey&&!event.metaKey&&target.classList.contains('checklist-row')){event.preventDefault();openRow(id);void nextTick(()=>layout.value?.querySelector<HTMLTextAreaElement>('.detail-title-input')?.focus());return}
  if(event.key===' '&&target.classList.contains('checklist-row')){event.preventDefault();if(props.selectionMode){lastSelectedId.value=id;emit('select',id)}else toggleCompletion(id);return}
  if((event.ctrlKey||event.metaKey)&&event.key==='Enter'){event.preventDefault();event.stopPropagation();toggleCompletion(id);return}
  openChecklistMenu(event,id)
}
function focusRow(id:string){ const row=Array.from(layout.value?.querySelectorAll<HTMLElement>('.checklist-row')??[]).find(el=>el.dataset.taskId===id);row?.focus();row?.scrollIntoView?.({block:'nearest'}) }
function returnToRow(event: KeyboardEvent) {
  if (embedded || event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.key !== 'Escape' || propertyMenu.value || outlineOpen.value || detailFullscreen.value) return
  event.preventDefault()
  event.stopPropagation()
  focusRow(selectedId.value)
}
const taskDocuments = ref<InstanceType<typeof TaskDocuments> | null>(null)
function openChecklistMenu(event: MouseEvent | KeyboardEvent, id: string, fromDetail = false) {
  if (event instanceof KeyboardEvent) {
    if (!(event.shiftKey && event.key === 'F10') && event.key !== 'ContextMenu') return
    event.preventDefault()
  } else if (event.target instanceof Element && event.target.closest('input:not([type=checkbox]), textarea, [contenteditable="true"]')) return
  const task = props.contextItems.find(t => t.id === id) ?? props.items.find(t => t.id === id)
  if (!task) return
  event.preventDefault()
  event.stopPropagation()
  detailOnlySelection.value = embedded || !displayedRows.value.some(row => row.task.id === id)
  selectedId.value = id
  const documents = fromDetail ? taskDocuments.value : null
  function showDocuments(mode: 'link' | 'archive') {
    if (selectedId.value === id && documents === taskDocuments.value) void documents?.show(mode)
  }
  void contextMenu.value?.openAt(event, task, [
    ...(documents ? [
      { id:'link-document', label:'关联文档', icon:'ri-link', disabled:documents.blocked, run:()=>showDocuments('link') },
      { id:'archive-document', label:documents.archiveLabel, icon:'ri-book-2-line', disabled:documents.blocked, run:()=>showDocuments('archive') },
    ] : []),
    ...(task.workItemType !== 'note' && task.status !== '已放弃' ? [{
      id: 'complete', label: isComplete(task) ? '重新打开任务' : '完成任务',
      icon: isComplete(task) ? 'ri-restart-line' : 'ri-checkbox-circle-line',
      disabled: !pendingCompletion.value.has(id) && completionLocked(id), run: () => toggleCompletion(id),
    }] : []),
    ...(!popupDetail.value ? [{ id:'add-child', label:'添加子任务', icon:'ri-node-tree', disabled:childBlocked.value, run:()=>startChild(id) }] : []),
    { id:'delete', label:actions.isSub(id)?'删除子任务':'删除任务', icon:'ri-delete-bin-line', danger:true, separatorBefore:true,
      disabled:deleting.value || props.busy || actions.busy(id), run:()=>requestDelete(id,task.title||'未命名任务') },
  ])
}
async function uploadImage(file: File, done: (url: string | null, name: string) => void) {
  if (file.size > data.MAX_IMAGE_BYTES) { done(null, file.name); return }
  const image = await data.uploadImage(file, `任务 · ${selected.value?.title ?? ''}`)
  done(image?.url ?? null, image?.name ?? file.name)
}
</script>

<template>
  <div v-if="split?.error.value && !popupDetail" class="split-sync" role="status">{{ split.error.value }}<button @click="split.retry()">重试布局同步</button></div>
  <div v-scroll-indicator ref="layout" @scroll.capture="rememberScroll" :class="{ 'embedded-detail': embedded, 'checklist-layout': !embedded, 'is-resizing': splitPointer !== null, 'is-compact': compact && !popupDetail, 'board-layout': board && !embedded, 'todo-checklist': hideGroups, 'popup-detail':popupDetail, 'detail-collapsed':detailCollapsed }" :style="embedded ? undefined : splitStyle">
    <div v-if="!embedded" class="checklist-list-pane"><slot name="list-header" />
    <div v-if="detailCollapsed && !popupDetail && !timeline && !overlayDetailMode" class="detail-reopen">
      <WaoButton variant="ghost" aria-label="展开任务详情" @click="expandDetail"><i class="ri-layout-right-line" aria-hidden="true" />展开详情</WaoButton>
    </div>
    <div v-if="timeline" class="timeline-controls" aria-label="时间线日期范围">
      <button type="button" title="上一段" aria-label="上一段时间线" @click="stepTimeline(-1)"><i class="ri-arrow-left-s-line" aria-hidden="true" /></button>
      <button type="button" title="下一段" aria-label="下一段时间线" @click="stepTimeline(1)"><i class="ri-arrow-right-s-line" aria-hidden="true" /></button>
      <button type="button" @click="timelineStart=''">回到今天</button>
      <input type="date" aria-label="时间线起始日期" :value="timelineFrom" @change="timelineStart=($event.target as HTMLInputElement).value" />
      <span class="timeline-hint">拖选日期排期 · 点日期看当日事项</span>
      <span v-if="timelineHidden" role="status">{{ timelineHidden }} 项在当前日期范围外</span>
      <button v-if="focusedDay" type="button" @click="focusedDay=''">返回全部日期</button>
      <WaoButton v-if="detailCollapsed && !popupDetail" class="timeline-reopen" variant="ghost" aria-label="展开任务详情" @click="expandDetail"><i class="ri-layout-right-line" />展开详情</WaoButton>
    </div>
    <WaoCard v-scroll-indicator class="checklist-tasks" :class="{ 'timeline-tasks':timeline }" :data-task-scroll="todoView?.layout ?? 'list'">
      <div v-if="timeline" class="timeline-line timeline-header">
        <span class="timeline-task-cell"><strong>任务</strong><small>每日事项</small></span><div class="timeline-track">
          <button v-for="(day, index) in timelineDays" :key="day" type="button" class="timeline-day"
            :class="{ 'timeline-today':day===today }" :aria-pressed="focusedDay===day"
            :aria-label="`${day}，${dayTasks[index]?.length} 项`" @click="focusedDay=focusedDay===day ? '' : day">
            <small>{{ day===today ? '今天' : '周'+weekDay(day) }}</small><time :datetime="day">{{ shortDay(day) }}</time>
            <small>{{ dayTasks[index]?.length ? dayTasks[index]?.length+' 项' : '—' }}</small>
          </button>
        </div>
      </div>
      <p v-if="!displayedRows.length && (!board || !groupedRows.length)" class="empty">{{ focusedDay && timeline ? '当天没有已排期或截止的事项' : query ? '没有匹配的任务，试试其他关键词' : timelineHidden ? '当前日期范围内没有任务' : '当前没有待办任务' }}</p>
      <div v-if="dragging && hierarchyDrag" class="root-drop" @dragover.prevent @drop.prevent="drop(null, $event)">拖到这里移为顶层任务</div>
      <div :class="{ 'board-columns':board }">
      <section v-for="section in groupedRows" :key="section.id" :class="{ 'board-column':board, 'board-drop':boardDrop===section.id }" @dragover="overBoard($event,section.id)" @dragleave="!($event.currentTarget as HTMLElement).contains($event.relatedTarget as Node | null) && (boardDrop=undefined)" @drop="dropBoard($event,section.id)">
      <div v-if="section.header" class="group-header">
        <h2 v-if="board" class="board-heading">{{ section.name }} <small>{{ section.rows.length }}</small></h2>
        <button v-else class="group-heading" :aria-expanded="!section.collapsed" @click="toggleSection(section.id)"><i :class="section.collapsed ? 'ri-arrow-right-s-line' : 'ri-arrow-down-s-line'"></i>{{ section.name }} <small>{{ section.count }}</small></button>
        <slot v-if="groupOverdue || todoView" name="section-action" :section="section" /><button v-else class="group-add-button" :aria-label="`在 ${section.name} 新建任务`" title="快速新建任务" @click="emit('add', section.id)"><i class="ri-add-line" aria-hidden="true"></i></button>
      </div>
      <div v-show="!section.collapsed">
      <slot name="group-add" :section="section" />
      <div v-for="{ task, depth, hasVisibleChildren, isLastInFamily, guides } in section.rows" :key="task.id" :class="{ 'timeline-line':timeline }">
      <div class="checklist-row" :tabindex="selectedId===task.id?0:-1" :aria-label="task.title" :data-task-id="task.id" @click.self="openRow(task.id)" @contextmenu.capture="openChecklistMenu($event, task.id)" @keydown="rowKey($event, task.id)" :draggable="!busy && (hierarchyDrag || canDragStatus(task) || canDragSidebar(task.id))" @dragstart="startDrag(task, $event)" @dragend="dragging = null; over = null; boardDrop = undefined" @dragover="hierarchyDrag && dragging && ($event.preventDefault(), over = { id: task.id, side: taskHierarchyDrop($event) })" @drop="hierarchyDrag && ($event.preventDefault(), $event.stopPropagation(), drop(task.id, $event))" :class="{ selected: selectedId === task.id && showRowSelection, 'is-subtask': !board && depth > 0, 'is-expanded-parent': !board && hasVisibleChildren, 'is-last-in-family': !board && isLastInFamily, 'is-parent-selected': !board && showRowSelection && isAncestorSelected(task.id, depth), 'timeline-task-cell':timeline, 'row-detailed':todoView?.showDetails || board, 'drop-inside': dragging && over?.id === task.id && over.side === 'inside', 'drop-before': dragging && over?.id === task.id && over.side === 'before', 'drop-after': dragging && over?.id === task.id && over.side === 'after' }" :style="{ paddingInlineStart: `${Math.min(depth, 6) * 16 + 8}px`, '--sub-depth': Math.min(depth, 6) }">
        <span v-if="!board && hasVisibleChildren" class="parent-tree-stem" :style="{ left: `${Math.min(depth, 6) * 16 + 16.5}px` }" aria-hidden="true" />
        <span v-if="!board && guides.length" class="subtask-guides" aria-hidden="true">
          <span v-for="guide in guides" :key="guide.level" class="subtask-guide" :class="`is-${guide.kind}`" :style="{ left: `${guide.level * 16 + 16.5}px` }" />
        </span>
        <span v-if="isListReorderableSubtask(task, depth)" class="subtask-drag-handle" title="拖拽调整子任务顺序" aria-hidden="true"><i class="ri-draggable" /></span>
        <span class="checklist-check-slot">
          <input v-if="selectionMode" type="checkbox" :checked="selectedIds?.includes(task.id)" :disabled="!matches.some(item=>item.id===task.id)" :aria-label="`选择任务 ${task.title}`" @click="onSelectionCheckboxClick(task.id, $event)" />
          <i v-else-if="task.workItemType==='note'" class="ri-sticky-note-line" aria-label="笔记" /><i v-else-if="task.status==='已放弃'" class="ri-close-circle-line" aria-label="已放弃" />
          <TaskProgressCircle v-else :size="depth > 0 ? 'sm' : 'md'" :status="progressStatus(task)" :priority="taskPriority(task)" :disabled="!pendingCompletion.has(task.id) && completionLocked(task.id)" :checkbox-label="`完成 ${task.title}`" @toggle="toggleCompletion(task.id)" />
        </span>
        <div class="checklist-main" @click.self="openRow(task.id)">
          <div class="checklist-title-line" @click.self="openRow(task.id)">
            <button class="task-select" :aria-pressed="showRowSelection ? selectedId === task.id : undefined" :aria-haspopup="popupDetail ? 'dialog' : undefined" @click="openRow(task.id)">
              <i v-if="pins.has(task.id)" class="ri-pushpin-line" aria-label="已置顶" /><span class="task-title" :class="{ finished: isComplete(task) }">{{ task.title || '未命名任务' }}</span>
            </button>
            <TaskBranchToggle v-if="section.expandable.has(task.id) && !(timeline && (focusedDay || query))" class="tree-toggle"
              :title="task.title" :aria-label="`${collapsed.includes(task.id) ? '展开' : '收起'} ${task.title}`"
              :collapsed="collapsed.includes(task.id)"
              :count="section.branchStats.get(task.id)?.total ?? 0"
              :done-count="section.branchStats.get(task.id)?.done ?? 0"
              @toggle="$emit('toggle', task.id)" />
            <TaskRowLabels v-if="todoTags && !timeline" :tags="todoTags(task.id)" />
            <span v-if="(hideGroups && !hideListName && depth === 0) || (task.desc && !todoView?.showDetails && todoView?.layout !== 'list')" class="task-list-trail">
              <span v-if="hideGroups && !hideListName && depth === 0" class="task-meta task-list-name" :title="listName(task)">{{ listName(task) }}</span>
              <i v-if="task.desc && !todoView?.showDetails && todoView?.layout !== 'list'" class="ri-file-text-line task-meta" aria-label="含描述" />
            </span>
          </div>
          <span v-if="todoView?.showDetails && (task.start || task.startAt)" class="row-execution task-meta" @click="openRow(task.id)">{{ taskExecutionLabel(task,today) }}<template v-if="task.startAt && task.endAt"> → {{ task.endAt.replace('T',' ').slice(0,16) }}</template></span>
          <TaskRowLabels v-if="timeline && todoView?.showDetails && todoTags" :tags="todoTags(task.id)" />
          <span v-if="todoView?.showDetails && taskDescPreview(task.desc)" class="row-preview" @click="openRow(task.id)">{{ taskDescPreview(task.desc) }}</span>
        </div>
        <TaskFollowUpLabel v-if="!timeline && !pendingCompletion.has(task.id)" :task="task" :today="today"
          :task-id="task.workItemType !== 'note' ? actions.source(task.id).taskId : undefined"
          :sub-id="task.workItemType !== 'note' ? actions.source(task.id).subId : undefined" />
        <TaskDueDate v-if="!timeline && task.due && task.workItemType!=='note'" compact :due="task.due" :today="today" :label="relativeDate(task)" :completed="isComplete(task)" :accessible-label="`修改 ${task.title} 的截止日期`" :disabled="actions.busy(task.id)" @change="changeDue($event,task.id)" />
        <TaskSchedulePopover v-else-if="!timeline && displayDate(task) && task.workItemType!=='note' && !actions.isSub(task.id)" :task="task" :day="today" :compact-label="relativeDate(task)" />
        <div class="row-actions">
          <button v-if="data.taskSaveState(actions.sourceId(task.id)) === 'error'" class="row-status-retry" :title="data.taskSaveError(actions.sourceId(task.id))" :aria-label="`重试保存 ${task.title}`" @click.stop="data.flushTask(actions.sourceId(task.id))">未保存 · 重试</button>
          <button v-if="todoView?.layout === 'list' && task.desc && !todoView.showDetails" type="button"
            class="row-description task-meta" :aria-label="'查看任务描述 ' + task.title" :aria-haspopup="popupDetail ? 'dialog' : undefined"
            @click="openRow(task.id)"><i class="ri-file-text-line" aria-hidden="true" /></button>
          <button class="row-more" :aria-label="`任务操作 ${task.title}`" @click="openChecklistMenu($event,task.id)"><i class="ri-more-line" /></button>
        </div>
      </div>
      <TaskTimelineTrack v-if="timeline" :task="task" :days="timelineDays" :today="today" :selected-day="focusedDay"
        :placement="placements.get(task.id)" :color="priorityColor(task)"
        :disabled="!!busy || actions.busy(task.id) || task.workItemType === 'note' || !placements.has(task.id)"
        @schedule="(first, last) => scheduleRange(task, first, last)" @open="openRow(task.id)" />
      </div>
      <p v-if="board && !section.rows.length" class="board-empty">暂无任务</p>
      </div></section></div>
    </WaoCard></div>
    <div v-if="split && !popupDetail && !overlayDetailMode" v-show="!detailCollapsed" class="checklist-divider" role="separator" tabindex="0" aria-label="调整任务清单和详情宽度" aria-orientation="vertical" :aria-valuenow="Math.round(splitRatio * 100)" :aria-valuemin="Math.round(boundSplit(.25) * 100)" :aria-valuemax="Math.round(boundSplit(.75) * 100)" title="拖动调整宽度；方向键微调，双击恢复默认" @pointerdown="startSplit" @pointermove="moveSplit" @pointerup="endSplit()" @pointercancel="endSplit(false)" @lostpointercapture="splitPointer !== null && endSplit(false)" @keydown="keySplit" @dblclick="split.set(.55)"></div>
    <Teleport to="body" :disabled="!detailOverlayActive">
    <button
      v-if="overlayDetailOpen && !detailFullscreen && !compact"
      type="button"
      class="detail-drawer-backdrop"
      aria-label="关闭任务详情抽屉"
      @click="closeOverlayDetail"
    />
    <div
      v-if="!popupDetail"
      v-show="overlayDetailMode ? overlayDetailOpen : !detailCollapsed"
      ref="detailHost"
      class="task-detail-host"
      :class="{
        'detail-fullscreen': detailFullscreen,
        'detail-mobile-drawer': overlayDetailOpen && compact && !detailFullscreen,
        'detail-board-drawer': overlayDetailOpen && !compact && !detailFullscreen,
      }"
      :data-todo-palette="detailOverlayActive ? palette : undefined"
      :role="detailOverlayActive ? 'dialog' : undefined"
      :aria-modal="detailOverlayActive ? true : undefined"
      :aria-label="detailFullscreen ? '任务详情全屏' : overlayDetailOpen ? '任务详情' : undefined"
      @keydown="trapDetailFocus"
      @scroll.capture="detailOverlayActive && rememberScroll($event)"
    >
    <WaoCard class="checklist-detail" @keydown="returnToRow" padding="roomy" aria-label="任务详情卡片">
      <div class="detail-header">
        <WaoButton
          v-if="overlayDetailOpen && compact && !detailFullscreen"
          variant="ghost"
          class="mobile-detail-back"
          aria-label="返回任务列表"
          @click="closeOverlayDetail"
        >
          <i class="ri-arrow-left-s-line" aria-hidden="true" /><span>返回</span>
        </WaoButton>
        <div v-if="selected" class="detail-caption">
          <span v-if="selected.workItemType==='note'"><i class="ri-sticky-note-line" /> 笔记</span>
          <span v-else-if="selected.status==='已放弃'">已放弃</span>
          <label v-else class="detail-completion">
            <TaskProgressCircle :status="progressStatus(selected)" :priority="taskPriority(selected)" :checkbox-label="`完成 ${selected.title}`" :disabled="!pendingCompletion.has(selected.id) && completionLocked(selected.id)" @toggle="toggleCompletion(selected.id)" />
            <span v-if="!hideGroups || pendingCompletion.has(selected.id)">{{ pendingCompletion.has(selected.id) ? '3 秒内可取消' : selected.status === '已完成' ? '已完成' : '未完成' }}</span>
          </label>
          <span v-if="selected.status !== '已完成' && selected.status!=='已放弃' && selected.workItemType!=='note'" ref="statusAnchor" class="property-anchor">
            <button class="status-pill" aria-label="任务状态" aria-haspopup="menu" :aria-expanded="propertyMenu === 'status'" :disabled="actions.busy(selected.id)" @click="propertyMenu = propertyMenu === 'status' ? null : 'status'">{{ projectStatusLabel(selected.status) }}</button>
            <CellMenu v-if="propertyMenu === 'status'" :anchor="statusAnchor" @close="propertyMenu = null">
              <button v-for="{ status, icon, label } in TASK_MENU_STATUSES" :key="status" role="menuitemradio"
                :aria-checked="status === taskProgressStatus(selected.status)" @click="changeStatus(status)">
                <i :class="icon" aria-hidden="true" />{{ label }}<i v-if="status === taskProgressStatus(selected.status)" class="ri-check-line" />
              </button>
            </CellMenu>
          </span>
          <TaskDueDate v-if="selected.workItemType!=='note'" :key="selected.id" :due="selected.due" :today="today" :completed="selected.status === '已完成'" :disabled="actions.busy(selected.id)" @change="changeDue" /><span v-if="selected.workItemType!=='note'" ref="priorityAnchor" class="priority-anchor">
            <button class="priority-flag" aria-label="任务优先级" :title="props.itemRefs[selected.id]?.priorityUnset ? '设置优先级' : selected.pr + ' · ' + PROJECT_PRIORITY_LABELS[selected.pr]" aria-haspopup="menu" :aria-expanded="propertyMenu === 'priority'" :style="{ color: priorityColor(selected) }" :disabled="actions.busy(selected.id)" @click="propertyMenu = propertyMenu === 'priority' ? null : 'priority'"><i :class="props.itemRefs[selected.id]?.priorityUnset ? 'ri-flag-line' : 'ri-flag-fill'"></i></button>
            <CellMenu v-if="propertyMenu === 'priority'" :anchor="priorityAnchor" @close="propertyMenu = null"><button v-if="props.itemRefs[selected.id]?.subId" role="menuitemradio" :aria-checked="!!props.itemRefs[selected.id]?.priorityUnset" @click="changePriority(undefined)">跟随父任务</button><button v-for="priority in priorities" :key="priority" class="priority-option" role="menuitemradio" :aria-checked="!props.itemRefs[selected.id]?.priorityUnset && selected.pr === priority" @click="changePriority(priority)"><i class="ri-flag-fill" :style="{ color: PROJECT_PRIORITY_COLORS[priority] }"></i><span class="priority-code">{{ priority }}</span><span class="priority-label">{{ PROJECT_PRIORITY_LABELS[priority] }}</span></button></CellMenu>
          </span><WaoButton class="more-actions" variant="ghost" aria-label="更多操作" title="更多操作" @click="openChecklistMenu($event,selected.id,true)"><i class="ri-more-line"></i></WaoButton></div>
        <div v-if="!mobileDetailDrawer || outline.length" class="detail-view-actions">
          <div v-if="outline.length" ref="outlineAnchor" class="description-outline-anchor" @mouseleave="closeOutline">
            <button class="outline-trigger" aria-label="任务描述目录" title="大纲" :aria-expanded="outlineOpen"
              @mouseenter="outlineOpen = true" @click="outlineOpen = true">
              <i class="ri-list-unordered" aria-hidden="true"></i><span>大纲</span>
            </button>
            <nav v-if="outlineOpen" class="description-outline" aria-label="任务描述目录">
              <button v-for="(heading, index) in outline" :key="index" :style="{ paddingInlineStart: `calc(var(--wao-space-1) * ${heading.level})` }" @click="jumpToHeading(index)">{{ heading.text }}</button>
            </nav>
          </div>
          <WaoButton
            v-if="selected && !mobileDetailDrawer"
            class="detail-expand"
            variant="ghost"
            :aria-label="detailFullscreen ? '退出任务详情全屏' : '全屏任务详情'"
            :title="detailFullscreen ? '退出全屏（Esc）' : '全屏任务详情'"
            @click="detailFullscreen ? exitDetailFullscreen() : enterDetailFullscreen()"
          >
            <i :class="detailFullscreen ? 'ri-fullscreen-exit-line' : 'ri-fullscreen-line'" aria-hidden="true" />
          </WaoButton>
          <WaoButton v-if="embedded && !detailFullscreen" variant="ghost" aria-label="关闭任务详情" title="关闭任务详情（Esc）" @click="emit('closeDetail')">
            <i class="ri-close-line" aria-hidden="true" />
          </WaoButton>
          <WaoButton v-else-if="overlayDetailOpen && !detailFullscreen && !mobileDetailDrawer" variant="ghost" aria-label="关闭任务详情" title="关闭任务详情（Esc）" @click="closeOverlayDetail">
            <i class="ri-close-line" aria-hidden="true" />
          </WaoButton>
          <WaoButton v-else-if="!embedded && !mobileDetailDrawer" variant="ghost" aria-label="收起任务详情" title="收起任务详情" @click="collapseDetail">
            <i class="ri-arrow-right-double-line" aria-hidden="true" />
          </WaoButton>
        </div>
      </div>
      <div v-scroll-indicator :data-task-scroll="`detail:${selectedId}`" class="detail-scroll"
        @click.self="embedded && !detailFullscreen && emit('closeDetail')">
      <template v-if="selected">
        <TodoSourceMessagePill
          v-if="!props.itemRefs[selected.id]?.subId"
          :task-id="props.itemRefs[selected.id]?.taskId ?? selected.id"
        />
        <div v-if="formatTimeboxRange(selected)" class="detail-timebox-bar">
          <button
            type="button"
            class="timebox-calendar-pill"
            :aria-label="`在日历中查看已排时间块 ${formatTimeboxRange(selected)}`"
            @click="openTaskTimeboxInCalendar(selected)"
          >
            <i class="ri-time-line" aria-hidden="true" />
            <span>已排时间块：{{ formatTimeboxRange(selected) }} · 看日历</span>
            <i class="ri-arrow-right-s-line" aria-hidden="true" />
          </button>
        </div>
        <h2 class="detail-title" :data-title="titleDraft">
          <textarea ref="titleField" rows="1" class="detail-title-input" aria-label="任务标题" :value="titleDraft" placeholder="任务标题"
            @input="editTitle" @blur="finishTitle" @compositionstart="titleComposition.start" @compositionend="titleComposition.end" @keydown="titleKey" />
        </h2>
        <TaskHashLabels :key="'hash:' + selected.id" :anchor="titleField" :editor="labelEditor" />
        <div ref="descriptionHost" :key="selected.id" class="checklist-description">
          <MarkdownEditor hide-image-button hide-character-count markdown-layout v-bind="DOCUMENT_EDITOR_FEATURES" disable-selection-menu hide-toolbar v-model="description" bare allow-h1 slash-commands :polishable="false" :min-height="144" placeholder="添加描述，输入 / 插入内容" @upload-image="uploadImage" @upload-file="uploadEditorFile" />
        </div>
        <div class="detail-secondary-actions">
        <TaskLabelEditor ref="labelEditor" compact :key="selected.id" :task-id="props.itemRefs[selected.id]?.taskId ?? selected.id" :sub-id="props.itemRefs[selected.id]?.subId" />
        </div>
        <section v-if="canAddChild || hasChildren" :class="{ 'detail-subtasks': hasChildren }" :aria-label="hasChildren ? '直属子任务' : undefined">
          <form v-if="addingChild && canAddChild" class="child-composer" @submit.prevent="addChild" @keydown.esc.stop.prevent="addingChild = false">
            <i class="ri-add-line" aria-hidden="true" />
            <input ref="childInput" :value="childDraft" aria-label="子任务名称" placeholder="添加子任务" :disabled="childBlocked" @input="storeChildDraft" @compositionstart="childComposition.start" @compositionend="childComposition.end" @keydown="childKey" />
            <WaoButton v-if="childDraft || childDraftError" type="submit" variant="ghost" :disabled="!childDraft.trim() || childBlocked">添加</WaoButton>
            <WaoButton v-if="childDraft || childDraftError" type="button" variant="ghost" @click="addingChild = false">收起</WaoButton>
            <p v-if="childDraftError" class="child-draft-error" role="alert">{{ childDraftError }}</p>
            <WaoButton v-if="saveState === 'error'" type="button" variant="ghost" @click="data.flushTask(source.taskId)">重试保存任务</WaoButton>
          </form>
          <WaoButton v-else-if="canAddChild" class="add-child-button" variant="ghost" :disabled="childBlocked" @click="startChild(selected.id)"><i class="ri-add-line" aria-hidden="true"></i>添加子任务</WaoButton>
          <div
            v-for="child in directChildren"
            :key="child.id"
            class="detail-subtask"
            :class="{
              'is-sub-dragging': detailSubtaskDrag.dragging.value?.itemKey === child.id,
              'sub-order-before': detailSubtaskDrag.over.value?.itemKey === child.id && !detailSubtaskDrag.over.value.after,
              'sub-order-after': detailSubtaskDrag.over.value?.itemKey === child.id && detailSubtaskDrag.over.value.after,
            }"
            :draggable="detailSubtaskDrag.canDragItem(child.id)"
            @dragstart="detailSubtaskDrag.onDragStart($event, child.id) || $event.preventDefault()"
            @dragover="detailSubtaskDrag.onDragOver($event, child.id)"
            @dragleave="detailSubtaskDrag.onDragLeave($event, child.id)"
            @dragend="detailSubtaskDrag.onDragEnd($event)"
            @drop="detailSubtaskDrag.onDrop($event, child.id)"
            @contextmenu.capture="openChecklistMenu($event, child.id)"
            @keydown="openChecklistMenu($event, child.id)"
          >
            <span v-if="detailSubtaskDrag.canDragItem(child.id)" class="subtask-drag-handle" title="拖拽调整子任务顺序" aria-hidden="true"><i class="ri-draggable" /></span>
            <i v-if="child.workItemType==='note' || child.status==='已放弃'" :class="child.workItemType==='note'?'ri-sticky-note-line':'ri-close-circle-line'" :aria-label="child.workItemType==='note'?'笔记':'已放弃'"></i>
            <TaskProgressCircle v-else :status="progressStatus(child)" :priority="taskPriority(child)" :disabled="!pendingCompletion.has(child.id) && completionLocked(child.id)" :checkbox-label="`完成子任务 ${child.title}`" @toggle="toggleCompletion(child.id)" />
            <button class="child-title" :class="{ finished: isComplete(child) }" @click="selectChild(child.id)">{{ child.title || '未命名任务' }}</button>
            <TaskAlarmButton v-if="child.workItemType!=='note'" compact v-bind="actions.source(child.id)" />
            <TaskDueDate v-if="child.due && child.workItemType!=='note'" compact :due="child.due" :today="today" :label="relativeDate(child)" :completed="isComplete(child)" :accessible-label="`修改 ${child.title} 的截止日期`" :disabled="actions.busy(child.id)" @change="changeDue($event,child.id)" />
            <button class="child-more" :aria-label="`子任务操作 ${child.title}`" @click="openChecklistMenu($event,child.id)"><i class="ri-more-line" aria-hidden="true" /></button>
          </div>
        </section>
        <TaskDocuments ref="taskDocuments" :key="`${useSessionStore().userId}:${selected.id}`" :task-id="source.taskId" :sub-id="source.subId" :title="taskTitle" :description="description" />
        <div class="save-status" aria-live="polite">
          <SaveHint :saving="saveState === 'saving'" :failed="saveState === 'error'" :saved-at="data.taskSavedAt(source.taskId)" :error-message="data.taskSaveError(source.taskId)" />
          <WaoButton v-if="saveState === 'error'" variant="ghost" @click="actions.open(selected.id)">查看保存问题</WaoButton>
        </div>
        <TaskComments :key="`${useSessionStore().account?.accountId ?? ''}:${useSessionStore().userId}:${source.taskId}:${source.subId ?? ''}`" :task-id="source.taskId" :sub-id="source.subId" />
      </template>
      <p v-else class="empty">选择左侧任务，在这里查看详情</p>
      </div>
    </WaoCard>
    </div>
    </Teleport>
  </div>
  <TaskContextMenu ref="contextMenu" @changed="detailOnlySelection=false" @status-changing="cancelCompletion" :item-refs="itemRefs" @date-changing="pendingDateChanges.add($event)" />
  <SettingsDialogShell v-if="deleteTarget" :title="deleteTarget.subId ? '删除子任务' : '删除任务'" icon="ri-delete-bin-line" width="460px" height="auto" :close-disabled="deleting" @close="deleteTarget = null">
    <div class="delete-content">
      <p class="delete-description">确定删除「{{ deleteTarget.title }}」？</p>
      <p class="delete-consequence">{{ deleteTarget.subId ? '下级子任务会保留并上移一级。' : '内嵌子事项会一并删除，独立子任务会保留并移回顶层。' }}</p>
      <p v-if="deleteError" class="child-draft-error" role="alert">{{ deleteError }}</p>
      <WaoButton v-if="deleteError && deleteTarget.subId" variant="ghost" @click="actions.open(deleteTarget.taskId)">查看保存问题</WaoButton>
    </div>
    <template #footer>
      <div class="delete-actions">
        <WaoButton variant="secondary" :disabled="deleting" @click="deleteTarget = null">取消</WaoButton>
        <WaoButton variant="danger" :loading="deleting" :disabled="deleteBusy" @click="confirmDelete">{{ deleteError ? '重试删除' : '确认删除' }}</WaoButton>
      </div>
    </template>
  </SettingsDialogShell>
</template>

<style scoped>
.checklist-list-pane {container-type:inline-size;}
.row-actions { display:contents; }
.row-description {
  display:inline-grid; place-items:center; padding:0; width:28px; min-height:38px;
  background:transparent; border:0; cursor:pointer;
}
.row-description:hover,.row-description:focus-visible { color:var(--wao-text-2); }
@media(pointer:coarse) { .row-description { width:44px; min-height:44px; } }
.child-more:focus-visible { outline:2px solid var(--wao-primary); outline-offset:2px; }
.row-status-retry { flex-shrink:0; border:0; background:transparent; color:var(--wao-danger-strong); font:inherit; font-size:var(--wao-font-caption); cursor:pointer; }
.child-more { width:24px; min-height:32px; padding:0; border:0; background:transparent; color:var(--wao-text-3); cursor:pointer; opacity:0; }
.detail-subtask:hover .child-more,.detail-subtask:focus-within .child-more { opacity:1; }
@media (pointer:coarse) { .child-more { opacity:1; min-width:44px; } }

.delete-content { display: flex; flex-direction: column; gap: var(--wao-space-1); padding: var(--wao-space-3); overflow-wrap: anywhere; }
.delete-description { margin: 0; color: var(--wao-text); font-size: var(--wao-font-body); }
.delete-consequence { margin: 0; color: var(--wao-text-3); font-size: var(--wao-font-help); }
.delete-actions { display: flex; justify-content: flex-end; flex-wrap: wrap; gap: var(--wao-space-1); }
@media (max-width: 650px) { .delete-content { padding: var(--wao-space-2); } }
.detail-secondary-actions {
  margin-block: 4px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  min-width: 0;
  font-size: var(--wao-font-help);
}
.detail-secondary-actions :deep(.task-labels.compact) { margin: 0; gap: 4px; min-height: 0; }
.detail-secondary-actions :deep(.task-labels.compact > button) { border-color: var(--wao-line-control); color: var(--wao-text-3); }
.description-outline-anchor { position: relative; z-index: 3; }
.outline-trigger {
  display: inline-flex; align-items: center; justify-content: center; gap: 4px;
  min-width: 28px; min-height: 28px; padding: 0 6px;
  border: 0; border-radius: var(--wao-radius-control); background: transparent;
  color: var(--wao-text-3); font: inherit; cursor: pointer;
}
.outline-trigger span { font-size: var(--wao-font-help); }
@container detail-header (max-width: 420px) {
  .outline-trigger span { display: none; }
}
.outline-trigger:hover, .outline-trigger[aria-expanded="true"] { background: var(--wao-bg-hover); color: var(--wao-primary-text); }
.description-outline { position: absolute; right: 0; top: 100%; width: min(280px, 100cqw - 90px); max-height: 50vh; overflow: auto; padding: var(--wao-space-1); border: 1px solid var(--wao-line-control); border-radius: var(--wao-radius-card); background: var(--wao-bg-card); box-shadow: var(--wao-shadow-pop); }
.description-outline button { display: block; width: 100%; min-height: 32px; padding-block: var(--wao-space-1); font-size: var(--wao-font-help); border: 0; background: transparent; color: var(--wao-text); text-align: left; overflow-wrap: anywhere; cursor: pointer; }
.description-outline button:hover { background: var(--wao-primary-soft); }
.checklist-description { padding-right: var(--wao-space-1); }
.checklist-description :deep(.tiptap > p.is-editor-empty:first-child::before) {
  font-size: var(--wao-font-reading);
  line-height: var(--wao-line-body);
}


.task-select { border:0; background:transparent; font:inherit; color:inherit; cursor:pointer; }
.split-sync { display:flex; gap:var(--wao-space-1); color:var(--wao-text-weak); font-size:var(--wao-font-caption); }
.split-sync button { border:0; background:transparent; color:var(--wao-primary-text); cursor:pointer; }
.checklist-divider { position:relative; align-self:stretch; min-height:440px; cursor:col-resize; touch-action:none; user-select:none; }
.checklist-divider::before { content:''; position:absolute; top:0; bottom:0; left:4px; width:1px; background:var(--wao-line); }
.checklist-divider:hover::before,.checklist-divider:focus-visible::before,.is-resizing .checklist-divider::before { background:var(--wao-primary); width:3px; left:3px; }
.checklist-divider:focus-visible { outline:2px solid var(--wao-primary); outline-offset:0; }
.is-resizing { user-select:none; cursor:col-resize; }
.checklist-layout.is-compact { grid-template-columns:minmax(0,1fr); }
.is-compact .checklist-divider { display:none; }
.is-compact .checklist-list-pane { padding-right:0; }
.is-compact .checklist-tasks { max-height:none; padding:0; }
.checklist-layout.board-layout .checklist-list-pane { padding-right:0; }
.checklist-layout.board-layout .checklist-tasks { padding-right:0; }
.checklist-list-pane { display:flex; flex-direction:column; min-width:0; min-height:0; overflow:hidden; padding-right:var(--wao-space-2); container-type:inline-size; }
.checklist-list-pane .checklist-tasks { flex:1; min-height:0; }
.row-more { border:0; background:transparent; color:var(--wao-text-3); cursor:pointer; width:28px; min-height:38px; opacity:0; flex-shrink:0; }
.checklist-row:hover .row-more,.row-more:focus-visible { opacity:1; }
.task-list-name { max-width:100px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
@container (max-width:420px) { .task-list-name { display:none; } }
@media(hover:none) { .row-more {opacity:1;min-height:44px;} }
.checklist-layout { display:grid; grid-template-columns:minmax(240px, 0.85fr) minmax(0, 1.3fr); align-items:start; font-family:var(--wao-font); font-size:var(--wao-font-body); line-height:1.5; }
.checklist-tasks,.checklist-detail { min-width:0; max-height:calc(100dvh - 220px); overflow:auto; border:0; border-radius:0; box-shadow:none; }
.checklist-tasks { position:relative; padding:0 var(--wao-space-2) 0 0; }
.checklist-detail {
  --detail-left:var(--wao-space-2);
  --detail-right:var(--wao-space-2);
  position:sticky; top:var(--wao-space-1); min-height:calc(100dvh - 240px);
  display:flex; flex-direction:column; overflow:hidden; padding:0;
  background:var(--wao-bg-card);
}
.detail-scroll {
  flex:1 1 auto; min-height:0; min-width:0; overflow:auto; overscroll-behavior:contain;
  padding:0 var(--detail-right) var(--wao-space-1) var(--detail-left);
}
.detail-header {
  container: detail-header / inline-size;
  display:flex;
  align-items:flex-start;
  gap:4px;
  flex:none;
  padding:var(--wao-space-1) var(--detail-right) 4px var(--detail-left);
  background:var(--wao-bg-card);
  border-bottom:1px solid var(--wao-line);
}
.detail-caption { display:flex; flex:1; min-width:0; flex-wrap:wrap; align-items:center; gap:4px var(--wao-space-1); color:var(--wao-text-weak); font-size:var(--wao-font-help); }
.detail-caption :deep(.due-trigger) { padding-block:2px; gap:4px; }
@container detail-header (max-width: 320px) {
  .detail-caption { gap: 3px; }
  .detail-caption .status-pill { padding-inline: 4px; }
  .detail-caption :deep(.due-trigger i) { display: none; }
}
.detail-caption .property-anchor { max-width:100%; overflow-wrap:anywhere; min-width:0; }
.property-anchor { display:inline-flex; align-items:center; }
.status-pill { display:inline-flex; align-items:center; height:20px; padding:0 var(--wao-space-1); color:var(--wao-text-2); border:1px solid var(--wao-line-control); border-radius:var(--wao-radius-pill); background:transparent; font:inherit; font-size:var(--wao-font-caption); line-height:1; white-space:nowrap; cursor:pointer; }
.detail-due { display:inline-flex; align-items:center; gap:var(--wao-space-1); white-space:nowrap; }
.detail-timebox-bar { margin-bottom:var(--wao-space-1); }
.timebox-calendar-pill { display:inline-flex; align-items:center; gap:5px; max-width:100%; padding:4px 10px; border:1px solid var(--wao-primary-line); border-radius:var(--wao-radius-pill); background:var(--wao-primary-soft); color:var(--wao-primary-text); font:500 var(--wao-font-caption)/1.4 var(--wao-font); cursor:pointer; }
.timebox-calendar-pill:hover { background:var(--wao-primary-soft-2); }
.timebox-calendar-pill:focus-visible { outline:2px solid var(--wao-primary); outline-offset:2px; }
.detail-completion { display:flex; align-items:center; gap:var(--wao-space-1); cursor:pointer; }
.priority-anchor { margin-left:auto; display:inline-flex; }
.priority-flag { display:inline-flex; align-items:center; justify-content:center; width:28px; height:28px; border:0; background:transparent; border-radius:var(--wao-radius-control); font-size:var(--wao-font-section); cursor:pointer; }
.priority-flag:hover { background:var(--wao-bg-sub); }
.detail-subtasks { margin-top:4px; border-top:1px solid var(--wao-line); }
.detail-subtask { position:relative; display:flex; align-items:center; gap:var(--wao-space-1); min-height:32px; border-bottom:1px solid var(--wao-line); transition:background-color 0.12s ease, opacity 0.12s ease; }
.detail-subtask:hover { background:var(--wao-bg-hover); }
.detail-subtask.is-sub-dragging { opacity:0.45; background:var(--wao-primary-tint); }
.detail-subtask.sub-order-before::before,
.detail-subtask.sub-order-after::after { content:""; position:absolute; left:0; right:0; height:2px; border-radius:var(--wao-radius-checkbox); background:var(--wao-primary); pointer-events:none; z-index:2; }
.detail-subtask.sub-order-before::before { top:0; }
.detail-subtask.sub-order-after::after { bottom:0; }
.subtask-drag-handle { display:inline-grid; place-items:center; flex:0 0 14px; width:14px; height:20px; color:var(--wao-text-3); font-size:var(--wao-font-caption); cursor:grab; opacity:0; transition:opacity 0.12s ease, color 0.12s ease; }
.checklist-row.is-subtask > .subtask-drag-handle { position:absolute; left:calc(var(--sub-depth, 1) * 16px - 15px); top:50%; transform:translateY(-50%); z-index:1; }
.subtask-drag-handle:active { cursor:grabbing; }
.detail-subtask:is(:hover, :focus-within, .is-sub-dragging) .subtask-drag-handle,
.checklist-row.is-subtask:is(:hover, :focus-within) .subtask-drag-handle { opacity:0.78; }
.subtask-drag-handle:hover { opacity:1; color:var(--wao-primary-text); }
@media (hover:none), (pointer:coarse) { .subtask-drag-handle { display:none; } }
.child-title { flex:1; min-width:0; padding:4px 0; border:0; background:transparent; font:inherit; font-weight:400; color:var(--wao-text-2); text-align:left; overflow-wrap:anywhere; cursor:pointer; }
.child-composer { display:flex; flex-wrap:wrap; align-items:center; gap:var(--wao-space-1); margin-top:2px; font-size:var(--wao-font-help); }
.child-composer input { flex:1; min-width:120px; min-height:32px; border:0; border-radius:0; padding:4px 0; background:transparent; color:var(--wao-text); font:inherit; }
.child-composer > i,.child-composer input::placeholder { color:var(--wao-text-3); }
.child-draft-error { width:100%; margin:0; color:var(--wao-danger-strong); font-size:var(--wao-font-caption); }
.add-child-button { margin-top:2px; padding:0; font-size:var(--wao-font-help); color:var(--wao-text-3); }

.checklist-row { position:relative; display:flex; align-items:center; gap:var(--wao-space-1); padding-inline-end:6px; border-radius:var(--wao-radius-control); min-height:40px; contain:layout style; transition:background-color 0.12s ease; }
.checklist-row::after { content:""; position:absolute; inset-inline:34px 8px; bottom:0; height:1px; background:var(--wao-divider); pointer-events:none; }
.checklist-row:hover { background:var(--wao-bg-hover); }
.checklist-row.selected { background:var(--wao-task-selected-bg); box-shadow:var(--wao-task-selected-shadow); }
.checklist-row.is-expanded-parent { border-bottom-left-radius:0; border-bottom-right-radius:0; }
.checklist-row.is-expanded-parent::after,
.checklist-row.selected::after,
.checklist-row:hover::after { opacity:0; }
.checklist-row.is-subtask { min-height:34px; border-radius:0; background:var(--wao-subtask-surface); }
.checklist-row.is-subtask::after { inset-inline-start:calc(32px + var(--sub-depth, 1) * 16px); background:var(--wao-divider-2); }
.checklist-row.is-subtask.is-parent-selected { background:var(--wao-subtask-group-selected-bg); }
.checklist-row.is-subtask.is-last-in-family { border-bottom-left-radius:var(--wao-radius-control); border-bottom-right-radius:var(--wao-radius-control); margin-bottom:3px; }
.checklist-row.is-subtask.is-last-in-family::after { opacity:0; }
.checklist-row.is-subtask:hover { background:var(--wao-subtask-surface-hover); }
.checklist-row.is-subtask.selected { background:var(--wao-task-selected-bg); box-shadow:var(--wao-task-selected-shadow); }
.checklist-check-slot { display:inline-grid; place-items:center; flex:0 0 18px; width:18px; height:18px; }
.parent-tree-stem { position:absolute; top:calc(50% + 8px); bottom:0; width:1px; background:var(--wao-subtask-guide); pointer-events:none; }
.checklist-row.is-subtask .parent-tree-stem { top:calc(50% + 6.5px); }
.checklist-row.selected .parent-tree-stem { background:var(--wao-subtask-guide-active); }
.subtask-guides { position:absolute; inset:0; pointer-events:none; }
.subtask-guide { position:absolute; top:0; bottom:0; width:1px; background:var(--wao-subtask-guide); }
.subtask-guide.is-branch::after { content:""; position:absolute; top:50%; left:0; width:5px; height:1px; background:var(--wao-subtask-guide); }
.subtask-guide.is-last { bottom:auto; height:50%; width:5px; background:transparent; border-left:1px solid var(--wao-subtask-guide); border-bottom:1px solid var(--wao-subtask-guide); border-bottom-left-radius:var(--wao-radius-checkbox); }
.checklist-row.is-parent-selected .subtask-guide,
.checklist-row.is-parent-selected .subtask-guide.is-branch::after { background:var(--wao-subtask-guide-active); }
.checklist-row.is-parent-selected .subtask-guide.is-last { background:transparent; border-color:var(--wao-subtask-guide-active); }
input[type=checkbox] { appearance:none; box-sizing:border-box; border:1px solid var(--wao-text-weak); border-radius:var(--wao-radius-checkbox); background:var(--wao-bg-card); display:grid; place-content:center; flex-shrink:0; accent-color:var(--wao-primary); width:14px; height:14px; margin:0; }
input[type=checkbox]:checked { background:var(--wao-primary); border-color:var(--wao-primary); }
input[type=checkbox]:checked::after { content:'✓'; color:var(--wao-on-primary); font-size:var(--wao-font-caption); line-height:1; }
.group-header { display:flex; align-items:center; min-height:40px; margin-top:var(--wao-space-1); }
.group-heading { flex:1; min-width:0; border:0; background:transparent; color:var(--wao-text); text-align:left; padding:var(--wao-space-1); font:inherit; cursor:pointer; }
.group-add-button { display:inline-flex; align-items:center; justify-content:center; flex-shrink:0; width:28px; height:28px; padding:0; border:0; background:transparent; color:var(--wao-text-3); border-radius:var(--wao-radius-control); cursor:pointer; opacity:0; }
.group-add-button i { font-size:16px; }
.group-header:hover .group-add-button, .group-header:focus-within .group-add-button { opacity:1; }
.group-add-button:hover { color:var(--wao-on-primary); background:var(--wao-primary); }
@media (hover:none) { .group-add-button { opacity:1; } }
.group-heading small { color:var(--wao-text-weak); }
.cell-menu button.priority-option { display:grid; grid-template-columns:16px 24px 1fr; justify-content:start; gap:var(--wao-space-2); }
.priority-option > i { text-align:center; }
.priority-code { font-variant-numeric:tabular-nums; }
.cell-menu button.priority-option[aria-checked=true] { background:var(--wao-primary-soft); color:var(--wao-primary-text); }
.checklist-tasks { padding-bottom: calc(var(--wao-control-height) + var(--wao-space-3)); }
.root-drop { position:absolute; bottom:0; left:0; right:0; z-index:1; background:var(--wao-bg-card); padding:var(--wao-space-2); border:1px dashed var(--wao-primary); color:var(--wao-primary-text); }
.drop-inside { outline:1px solid var(--wao-primary); background:var(--wao-primary-soft); }
.drop-before::before,
.drop-after::after,
.checklist-row.drop-after::after,
.checklist-row.is-subtask.drop-after::after,
.checklist-row.is-subtask.is-last-in-family.drop-after::after { content:""; position:absolute; inset-inline:0; height:2px; background:var(--wao-primary); opacity:1; pointer-events:none; z-index:2; }
.drop-before::before { top:0; }
.drop-after::after { bottom:0; }
.checklist-main { display:flex; flex-direction:column; justify-content:center; flex:1; min-width:0; }
.checklist-title-line { display:flex; align-items:center; gap:6px; min-width:0; width:100%; }
.checklist-title-line :deep(.row-labels) { flex:0 0 auto; max-width:176px; overflow:hidden; }
.checklist-title-line :deep(.label-chip) { flex-shrink:0; max-width:72px; }
.checklist-title-line .task-list-trail { display:inline-flex; align-items:center; flex-wrap:nowrap; gap:4px; margin-inline-start:auto; min-width:0; flex:0 1 auto; }
.checklist-title-line .task-list-name { margin-inline-start:0; flex:0 1 auto; max-width:88px; }
.task-select { display:inline-flex; align-items:center; gap:4px; flex:1 1 156px; min-width:min(156px, 52%); max-width:100%; overflow:hidden; min-height:38px; padding:0; text-align:left; font-size:var(--wao-font-body); }
.checklist-row.is-subtask .task-select { min-height:32px; font-size:var(--wao-font-help); }
.task-title { font-family:var(--wao-font); font-weight:450; color:var(--wao-text); min-width:0; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; line-height:1.5; }
.checklist-row.is-expanded-parent .task-title { font-weight:500; }
.checklist-row.is-subtask .task-title { font-weight:400; color:var(--wao-text-2); }
.task-title.finished,
.checklist-row.is-subtask .task-title.finished { text-decoration:line-through; color:var(--wao-text-weak); }
.checklist-row .task-select:hover .task-title,
.checklist-row.is-subtask .task-select:hover .task-title { color:var(--wao-primary-text); }
.task-meta.overdue { color:var(--wao-danger-strong); }
.task-meta { flex-shrink:0; color:var(--wao-text-3); font-size:var(--wao-font-caption); }
.row-detailed .checklist-main { gap:2px; padding-block:var(--wao-space-1); }
.row-detailed .checklist-title-line { flex-wrap:wrap; gap:4px var(--wao-space-1); }
.row-detailed .task-select { flex:1 1 100%; min-width:0; min-height:24px; }
.row-detailed .checklist-title-line :deep(.row-labels) { max-width:100%; }
.row-detailed .checklist-title-line :deep(.label-chip) { max-width:120px; }
.row-detailed .task-title { white-space:normal; overflow-wrap:anywhere; }
.row-preview,.row-execution { min-width:0; overflow-wrap:anywhere; color:var(--wao-text-3); font-size:var(--wao-font-help); cursor:pointer; }
.row-preview { display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; overflow:hidden; }
.board-columns { display:flex; align-items:stretch; gap:var(--wao-space-2); min-height:100%; min-width:100%; width:100%; max-width:none; padding:var(--wao-space-1) var(--wao-space-1) var(--wao-space-3) 0; box-sizing:border-box; }
.board-column { flex:1 1 clamp(240px, 30cqw, 360px); min-width:240px; min-height:180px; padding:0 var(--wao-space-1) var(--wao-space-3); border:1px solid var(--wao-line); border-radius:var(--wao-radius-card); background:var(--wao-bg-sub); box-sizing:border-box; }
.board-column.board-drop { border-color:var(--wao-primary); background:var(--wao-primary-soft); }
.board-column .group-header { margin:0; }
.board-column .board-heading { margin:0; padding:var(--wao-space-1); font-size:var(--wao-font-card-title); }
.board-heading small,.board-empty { color:var(--wao-text-3); font-size:var(--wao-font-help); font-weight:400; }
.board-empty { margin:var(--wao-space-1); }
.board-column .checklist-row {
  display:grid;
  grid-template-columns:auto minmax(0, 1fr);
  gap:0 var(--wao-space-1);
  margin-bottom:var(--wao-space-1);
  padding:var(--wao-space-1);
  border:1px solid var(--wao-line);
  background:var(--wao-bg-card);
}
.board-column .checklist-row:hover,.board-column .checklist-row.selected { border-color:var(--wao-primary); }
.board-column .task-select { padding:0; }
.board-column .follow-up { grid-column:2; }
.board-column .row-actions {
  grid-column:1 / -1;
  display:flex;
  flex-wrap:wrap;
  align-items:center;
  justify-content:flex-end;
  column-gap:calc(var(--wao-space-1) / 2);
}
.board-column .row-more { min-height:28px; }
@media (hover:none), (pointer:coarse) {
  .board-column .row-more,.board-column .row-status-retry { min-width:44px; min-height:44px; }
}
.timeline-controls { display:flex; align-items:center; flex-wrap:wrap; gap:4px; margin-bottom:var(--wao-space-1); color:var(--wao-text-3); font-size:var(--wao-font-help); }
.timeline-controls button,.timeline-controls input { min-height:36px; padding:4px 6px; border:1px solid var(--wao-line-control); border-radius:var(--wao-radius-control); background:var(--wao-bg-card); color:var(--wao-text); font:inherit; }
.timeline-controls button { cursor:pointer; }
.timeline-controls button:hover { background:var(--wao-bg-hover); }
.timeline-controls span { padding-inline:4px; }
.timeline-controls .timeline-reopen { margin-inline-start:auto; }
.timeline-tasks { --timeline-task-width:clamp(152px,29cqw,360px); }
.timeline-line { display:grid; grid-template-columns:var(--timeline-task-width) minmax(0,1fr); width:100%; min-width:calc(var(--timeline-task-width) + 14 * 42px); min-height:44px; border-bottom:1px solid var(--wao-line); }
.timeline-header { position:sticky; top:0; z-index:4; background:var(--wao-bg-card); color:var(--wao-text-3); font-size:var(--wao-font-caption); }
.timeline-task-cell { position:sticky; left:0; z-index:2; border-right:1px solid var(--wao-line); border-radius:0; background:var(--wao-bg-card); }
.timeline-header .timeline-task-cell { display:flex; flex-direction:column; justify-content:flex-end; gap:2px; padding:var(--wao-space-1); }
.timeline-header strong { color:var(--wao-text); font-size:var(--wao-font-body); }
.timeline-task-cell .task-list-name,.timeline-task-cell .row-status,.timeline-task-cell .task-meta:not(.row-execution) { display:none; }
.timeline-track { display:grid; grid-template-columns:repeat(14,minmax(0,1fr)); align-items:center; }
.timeline-day { display:grid; justify-items:center; gap:1px; padding:4px 0; border:0; background:transparent; color:inherit; cursor:pointer; font:inherit; font-variant-numeric:tabular-nums; }
.timeline-day:hover,.timeline-day[aria-pressed=true] { background:var(--wao-primary-soft); color:var(--wao-primary-text); }
.timeline-day time { font-weight:var(--wao-weight-heading); }
.timeline-today { color:var(--wao-primary-text); background:var(--wao-bg-sub); }
.timeline-line .checklist-row { margin:0; border-bottom:0; }
.timeline-line .task-title { white-space:normal; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow-wrap:anywhere; }
@media (pointer:coarse) { .timeline-controls button,.timeline-controls input { min-height:44px; } }

/* Mirror the wrapped title for WebKit versions without field-sizing: content. */
.detail-title {
  display:grid;
  grid-template-columns:minmax(0,1fr);
  margin:var(--wao-space-1) 0 0;
  font:var(--wao-weight-heading) var(--wao-font-title)/var(--wao-line-heading) var(--wao-font);
}
.detail-title::after,.detail-title-input {
  grid-area:1 / 1;
  font:inherit;
  white-space:pre-wrap;
  overflow-wrap:anywhere;
}
.detail-title::after { content:attr(data-title) '\200b'; visibility:hidden; }
.detail-title-input { width:100%; min-width:0; box-sizing:border-box; resize:none; overflow:hidden; margin:0; padding:0; border:0; background:transparent; color:var(--wao-text); }
.detail-title-input:focus-visible { outline: 1px solid var(--wao-line-control); outline-offset: 2px; }
.save-status { display:flex; gap:var(--wao-space-2); flex-wrap:wrap; }
.save-status:not(:has(.save-feedback:only-child:empty)) { margin-top:var(--wao-space-1); }
.empty { padding:var(--wao-space-2); color:var(--wao-text-weak); }
button:focus-visible,input:focus-visible,select:focus-visible { outline:2px solid var(--wao-primary); outline-offset:2px; }
@media(max-width:760px) {
  .child-composer input { font-size:var(--wao-font-card-title); }
  .group-add-button { width:44px; height:44px; }
  .checklist-layout { grid-template-columns:minmax(0,1fr) !important; }
  .checklist-divider { display:none; }
  .checklist-tasks { max-height:none; padding:0; }
  .task-select { min-height:44px; }
}
@container (max-width:420px) {
  .checklist-title-line { flex-wrap:wrap; column-gap:4px; row-gap:2px; padding-block:4px; }
  .checklist-tasks[data-task-scroll='list'] .checklist-row { gap:4px; }
  .checklist-tasks[data-task-scroll='list'] .task-select { padding-inline-end:0; min-height:28px; }
  .checklist-title-line .row-labels { max-width:100%; }
  .checklist-title-line .task-meta { font-size:var(--wao-font-caption); }
}
.task-detail-host { display:contents; }
.embedded-detail { display:flex; height:100%; font:400 var(--wao-font-body)/1.5 var(--wao-font); }
.embedded-detail .checklist-detail { position:static; flex:1; min-height:0; max-height:none; border:0; }
@container detail-header (max-width: 360px) {
  .embedded-detail .detail-expand, .embedded-detail .priority-anchor { display:none; }
}
.detail-view-actions { display:flex; margin-left:auto; flex-shrink:0; }
.detail-view-actions .wao-button,.detail-caption .more-actions {
  width:28px;
  min-height:28px;
  padding:0;
  color:var(--wao-text-3);
}
@media (pointer:fine) {
  .detail-secondary-actions :deep(> button) { min-height:28px; }
  .child-composer .wao-button,.add-child-button { min-height:32px; padding-block:0; }
}
@media (pointer:coarse) {
  .detail-view-actions .wao-button,.detail-caption .more-actions,.priority-flag,.outline-trigger,.child-composer input,.child-title { min-width:44px; min-height:44px; }
}
.detail-reopen { display:flex; justify-content:flex-end; }
.detail-drawer-backdrop {
  position:fixed;
  inset:0;
  z-index:var(--wao-z-panel);
  padding:0;
  border:0;
  background:var(--wao-mask-bg);
  cursor:pointer;
}
.detail-mobile-drawer {
  position:fixed;
  inset:0;
  z-index:var(--wao-z-panel);
  display:flex;
  min-width:0;
  background:var(--wao-todo-detail-bg,var(--wao-bg-card));
  color:var(--wao-text);
  font-family:var(--wao-font);
  font-size:var(--wao-font-body);
}
.detail-mobile-drawer .checklist-detail {
  position:static;
  flex:1;
  height:100%;
  min-height:0;
  max-height:none;
  box-sizing:border-box;
  border:0;
  --detail-left:var(--wao-space-2);
  --detail-right:var(--wao-space-2);
}
.detail-mobile-drawer .detail-header {
  align-items:center;
  flex-wrap:nowrap;
  min-height:46px;
  padding-block:4px;
}
.detail-mobile-drawer .detail-caption {
  flex-wrap:nowrap;
  gap:4px;
  overflow:hidden;
}
.detail-mobile-drawer .detail-caption .more-actions,
.detail-mobile-drawer .priority-flag {
  min-width:34px;
  width:34px;
  min-height:36px;
  height:36px;
}
.detail-mobile-drawer .detail-scroll {
  padding-bottom:calc(var(--wao-space-4) + env(safe-area-inset-bottom));
}
.detail-board-drawer {
  position:fixed;
  top:0;
  right:0;
  bottom:0;
  width:min(560px, 92vw);
  z-index:var(--wao-z-panel);
  display:flex;
  min-width:0;
  background:var(--wao-todo-detail-bg,var(--wao-bg-card));
  border-left:1px solid var(--wao-line);
  box-shadow:var(--wao-shadow-modal);
  color:var(--wao-text);
  font-family:var(--wao-font);
  font-size:var(--wao-font-body);
}
.detail-board-drawer .checklist-detail {
  position:static;
  flex:1;
  height:100%;
  min-height:0;
  max-height:none;
  box-sizing:border-box;
  border:0;
  --detail-left:var(--wao-space-3);
  --detail-right:var(--wao-space-3);
}
.mobile-detail-back {
  flex:none;
  min-height:36px;
  padding:0 var(--wao-space-1);
  color:var(--wao-text-2);
  gap:2px;
}
.detail-fullscreen {
  position:fixed;
  inset:0;
  z-index:var(--wao-z-panel);
  display:flex;
  min-width:0;
  background:var(--wao-todo-detail-bg,var(--wao-bg-card));
  color:var(--wao-text);
  font-family:var(--wao-font);
  font-size:var(--wao-font-body);
}
.detail-fullscreen .checklist-detail {
  position:static;
  flex:1;
  height:100%;
  min-height:0;
  max-height:none;
  box-sizing:border-box;
  --detail-left:clamp(16px,4vw,64px);
  --detail-right:clamp(16px,4vw,64px);
}
@media (hover: hover) and (min-width: 601px) {
  .checklist-detail:has(.checklist-description) { --editor-outset: 44px; --detail-left:48px; }
}
</style>
