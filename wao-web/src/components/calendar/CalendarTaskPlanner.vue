<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import type { Task, Project } from '@/types'
import { scheduleSnapshot, sameSchedule, type TaskSchedule } from '@/utils/taskSchedule'
import { findNextFreeTimeboxSlot, scheduleSummary, validateSchedule, type TimeboxBusyInterval } from '@/utils/calendarPlanning'
import { nowIso } from '@/utils/time'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoField from '@/components/ui/WaoField.vue'

type PlannerScope = 'todayOverdue' | 'unplanned' | 'all'

const props = defineProps<{
  tasks: Task[]
  projects: Project[]
  identity: string
  date: string
  loading: boolean
  loadError: boolean
  busySlots?: ReadonlyArray<TimeboxBusyInterval>
  today?: string
  nowTime?: string
  save: (id: string, after: TaskSchedule, expectedVersion: string | undefined, before: TaskSchedule) => Promise<boolean>
}>()

const emit = defineEmits<{
  drag: [id: string, event: DragEvent]
  dragend: []
  open: [id: string]
  retry: []
  close: []
  scheduled: [payload: { taskId: string; startAt: string; endAt: string }]
}>()

const todayRef = computed(() => props.today || props.date)

function overdueDaysOf(task: Task): number {
  if (!task.due || !/^\d{4}-\d{2}-\d{2}$/.test(task.due) || task.due >= todayRef.value) return 0
  return Math.max(1, Math.round((Date.parse(`${todayRef.value}T00:00:00Z`) - Date.parse(`${task.due}T00:00:00Z`)) / 86_400_000))
}

function isTodayOrOverdue(task: Task): boolean {
  return Boolean(task.due && /^\d{4}-\d{2}-\d{2}$/.test(task.due) && task.due <= todayRef.value)
}

function isTimeboxed(task: Task): boolean {
  return Boolean(task.startAt && task.endAt)
}

const todayOverdueCount = computed(() => props.tasks.filter(isTodayOrOverdue).length)
const userSelectedScope = ref(false)
const query = ref('')
const scope = ref<PlannerScope>(todayOverdueCount.value > 0 ? 'todayOverdue' : 'unplanned')
const project = ref('*')
const count = ref(50)
const id = ref('')
const mode = ref<'day' | 'time'>('day')
const day = ref('')
const start = ref('')
const end = ref('')
const before = ref<TaskSchedule>({})
const version = ref<string>()
const busy = ref(false)
const quickBusyId = ref('')
const error = ref('')
const draftError = ref('')
const restored = ref(false)
const quickNotice = ref<{ taskId: string; title: string; rangeLabel: string; before: TaskSchedule; after: TaskSchedule } | null>(null)
const quickError = ref('')
const editor = ref<HTMLElement>()
let identityEpoch = 0

watch(todayOverdueCount, (nextCount, prevCount) => {
  if (!userSelectedScope.value && prevCount === 0 && nextCount > 0) {
    scope.value = 'todayOverdue'
  }
})

function selectScope(nextScope: PlannerScope) {
  userSelectedScope.value = true
  scope.value = nextScope
}

const selected = computed(() => props.tasks.find(task => task.id === id.value))
const changedElsewhere = computed(() => !!selected.value && (selected.value.editVersion !== version.value || !sameSchedule(selected.value, before.value)))

const candidates = computed(() => {
  const normalizedQuery = query.value.trim().toLocaleLowerCase()
  const filtered = props.tasks.filter(task => {
    const scopeMatch = scope.value === 'all'
      ? true
      : scope.value === 'todayOverdue'
        ? isTodayOrOverdue(task)
        : (!task.start && !task.startAt)
    if (!scopeMatch) return false
    if (project.value !== '*' && task.project !== project.value) return false
    if (!normalizedQuery) return true
    const projectName = props.projects.find(p => p.id === task.project)?.name || ''
    return `${task.title} ${projectName}`.toLocaleLowerCase().includes(normalizedQuery)
  })
  if (scope.value !== 'todayOverdue') return filtered
  return [...filtered].sort((a, b) => {
    const overdueDiff = overdueDaysOf(b) - overdueDaysOf(a)
    if (overdueDiff !== 0) return overdueDiff
    const aDue = a.due || ''
    const bDue = b.due || ''
    if (aDue !== bDue) return aDue.localeCompare(bDue)
    const aScheduled = a.startAt ? 1 : 0
    const bScheduled = b.startAt ? 1 : 0
    return aScheduled - bScheduled
  })
})

const visible = computed(() => candidates.value.slice(0, count.value))
const draftKey = computed(() => `wao-calendar-plan:${props.identity}:${id.value}`)
const proposal = computed<TaskSchedule>(() => mode.value === 'time'
  ? { start: start.value.slice(0, 10), startAt: start.value || null, endAt: end.value || null, schedulePeriod: null }
  : { start: day.value, startAt: null, endAt: null, schedulePeriod: null })

const mergedBusySlots = computed<TimeboxBusyInterval[]>(() => {
  const list: TimeboxBusyInterval[] = props.busySlots ? [...props.busySlots] : []
  for (const task of props.tasks) {
    if (task.startAt && task.endAt) {
      list.push({ start: task.startAt, end: task.endAt, taskId: task.id })
    }
  }
  return list
})

watch([query, scope, project], () => { count.value = 50 })
watch(() => props.identity, () => {
  identityEpoch++
  id.value = ''
  query.value = ''
  project.value = '*'
  error.value = ''
  quickError.value = ''
  quickNotice.value = null
  busy.value = false
  quickBusyId.value = ''
})

function remember() {
  if (!id.value) return
  try { localStorage.setItem(draftKey.value, JSON.stringify({ mode: mode.value, day: day.value, start: start.value, end: end.value, before: before.value, version: version.value })); draftError.value = '' }
  catch { draftError.value = '本机草稿未能保存，请保存后再离开页面。' }
}

async function editTask(taskId: string, restore = true) {
  if (busy.value) return
  const task = props.tasks.find(task => task.id === taskId)
  if (!task) return
  id.value = taskId; before.value = scheduleSnapshot(task); version.value = task.editVersion
  mode.value = task.startAt ? 'time' : 'day'; day.value = task.start || props.date
  start.value = task.startAt?.slice(0, 16) || `${props.date}T09:00`; end.value = task.endAt?.slice(0, 16) || `${props.date}T10:00`
  error.value = ''; draftError.value = ''; restored.value = false
  if (!restore) try { localStorage.removeItem(draftKey.value) } catch { draftError.value = '本机旧草稿未能清除，请保存后再离开页面。' }
  if (restore) try {
    const saved = JSON.parse(localStorage.getItem(draftKey.value) || 'null')
    if (saved && ['day', 'time'].includes(saved.mode) && typeof saved.day === 'string' && typeof saved.start === 'string' && typeof saved.end === 'string' && saved.before) {
      mode.value = saved.mode; day.value = saved.day; start.value = saved.start; end.value = saved.end; before.value = saved.before; version.value = saved.version; restored.value = true
    }
  } catch { draftError.value = '旧草稿无法读取，当前显示服务器记录。' }
  await nextTick(); editor.value?.scrollIntoView?.({ block: 'nearest' }); editor.value?.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true })
}

function closeEditor() { if (!busy.value) { remember(); id.value = '' } }

async function submit(clear = false) {
  if (!selected.value || busy.value) return
  const after = clear ? { start: '', startAt: null, endAt: null, schedulePeriod: null } : proposal.value
  if (!clear && !after.start) { error.value = '请选择执行日期'; return }
  error.value = validateSchedule(after)
  if (error.value) return
  if (changedElsewhere.value) { error.value = '任务已有后续修改，请先重新读取，再应用本次安排。'; return }
  remember(); busy.value = true
  const identity = props.identity, epoch = identityEpoch, taskId = id.value, key = draftKey.value
  try {
    const saved = await props.save(taskId, after, version.value, before.value)
    if (props.identity !== identity || identityEpoch !== epoch || id.value !== taskId) return
    if (!saved) { error.value = '执行安排尚未保存。请在页面上方重试，或打开任务处理保存冲突。'; return }
    try { localStorage.removeItem(key) } catch { /* Confirmed server save remains authoritative. */ }
    if (after.startAt && after.endAt) emit('scheduled', { taskId, startAt: after.startAt, endAt: after.endAt })
    id.value = ''; restored.value = false
  } catch (e) { if (props.identity === identity && identityEpoch === epoch) error.value = e instanceof Error ? e.message : '安排未保存，请重试。' }
  finally { if (props.identity === identity && identityEpoch === epoch) busy.value = false }
}

async function scheduleIntoFreeSlot(task: Task) {
  if (busy.value || quickBusyId.value) return
  quickError.value = ''
  const slot = findNextFreeTimeboxSlot(props.date, mergedBusySlots.value, {
    nowIso: props.nowTime ?? nowIso(),
    excludeTaskId: task.id,
  })
  if (!slot || !slot.startAt || !slot.endAt) {
    quickError.value = '当日 09:00–21:00 暂无可用空闲时段，可点“自选时间”手动设置。'
    return
  }
  const previous = scheduleSnapshot(task)
  const identity = props.identity
  const epoch = identityEpoch
  busy.value = true
  quickBusyId.value = task.id
  try {
    const saved = await props.save(task.id, slot, task.editVersion, previous)
    if (props.identity !== identity || identityEpoch !== epoch) return
    if (!saved) {
      quickError.value = '排入空闲未保存，请重试或点“自选时间”手动设置。'
      return
    }
    const rangeLabel = `${slot.startAt.slice(11, 16)}–${slot.endAt.slice(11, 16)}`
    quickNotice.value = { taskId: task.id, title: task.title, rangeLabel, before: previous, after: slot }
    emit('scheduled', { taskId: task.id, startAt: slot.startAt, endAt: slot.endAt })
  } catch (e) {
    if (props.identity === identity && identityEpoch === epoch) {
      quickError.value = e instanceof Error ? e.message : '排入空闲失败，请重试。'
    }
  } finally {
    if (props.identity === identity && identityEpoch === epoch) {
      busy.value = false
      quickBusyId.value = ''
    }
  }
}

async function undoQuickSchedule() {
  const notice = quickNotice.value
  if (!notice || busy.value) return
  const task = props.tasks.find(item => item.id === notice.taskId)
  if (!task) {
    quickNotice.value = null
    return
  }
  const identity = props.identity
  const epoch = identityEpoch
  busy.value = true
  quickError.value = ''
  try {
    const saved = await props.save(task.id, notice.before, task.editVersion, scheduleSnapshot(task))
    if (props.identity !== identity || identityEpoch !== epoch) return
    if (!saved) {
      quickError.value = '撤销排入失败，请稍后重试。'
      return
    }
    quickNotice.value = null
  } catch (e) {
    if (props.identity === identity && identityEpoch === epoch) {
      quickError.value = e instanceof Error ? e.message : '撤销排入失败，请重试。'
    }
  } finally {
    if (props.identity === identity && identityEpoch === epoch) busy.value = false
  }
}

defineExpose({ editTask, selectScope })
</script>
<template>
  <aside class="calendar-task-planner" aria-label="任务排期">
    <header><strong>任务排期</strong><WaoButton variant="ghost" aria-label="收起任务排期" @click="emit('close')"><i class="ri-close-line" /></WaoButton></header>
    <p class="hint">点“排入空闲”一键落位，或拖到时间轴精确排期。截止日期保持不变。</p>
    <div class="planner-scope-pills" role="tablist" aria-label="待排期范围">
      <button
        type="button"
        role="tab"
        class="scope-pill"
        :class="{ active: scope === 'todayOverdue' }"
        :aria-selected="scope === 'todayOverdue'"
        data-planner-scope="todayOverdue"
        @click="selectScope('todayOverdue')"
      >
        <span>今日与逾期</span>
        <span v-if="todayOverdueCount" class="scope-count wao-tabular">{{ todayOverdueCount }}</span>
      </button>
      <button
        type="button"
        role="tab"
        class="scope-pill"
        :class="{ active: scope === 'unplanned' }"
        :aria-selected="scope === 'unplanned'"
        data-planner-scope="unplanned"
        @click="selectScope('unplanned')"
      >未排期</button>
      <button
        type="button"
        role="tab"
        class="scope-pill"
        :class="{ active: scope === 'all' }"
        :aria-selected="scope === 'all'"
        data-planner-scope="all"
        @click="selectScope('all')"
      >全部</button>
    </div>
    <div class="planner-filters">
      <label>清单<select v-model="project"><option value="*">所有清单</option><option value="">收集箱</option><option v-for="p in projects" :key="p.id" :value="p.id">{{ p.name }}</option></select></label>
      <label class="planner-query">搜索<input v-model="query" type="search" placeholder="任务或清单名称" /></label>
    </div>
    <div v-if="quickNotice" class="planner-quick-notice" role="status" aria-live="polite">
      <span class="notice-text"><i class="ri-checkbox-circle-line" aria-hidden="true" />已排入 {{ quickNotice.rangeLabel }}</span>
      <button type="button" class="notice-undo" :disabled="busy" @click="undoQuickSchedule">撤销</button>
    </div>
    <p v-if="quickError" class="planner-quick-error" role="alert">{{ quickError }}</p>
    <p v-if="loadError" role="alert">任务读取失败，结果可能不完整。<WaoButton @click="emit('retry')">重试</WaoButton></p>
    <div v-if="id" ref="editor" class="planner-editor" @input="remember" @change="remember">
      <template v-if="selected"><strong>{{ selected.title }}</strong><small>上海时间 · {{ selected.due ? `截止 ${selected.due}` : '无截止日期' }}</small>
      <label>安排方式<select v-model="mode" :disabled="busy"><option value="day">全天</option><option value="time">时间段</option></select></label>
      <WaoField v-if="mode==='day'" label="执行日期" v-slot="field"><input :id="field.id" v-model="day" type="date" :disabled="busy" /></WaoField>
      <template v-else><WaoField label="开始时间" v-slot="field"><input :id="field.id" v-model="start" type="datetime-local" :disabled="busy" /></WaoField><WaoField label="结束时间" v-slot="field"><input :id="field.id" v-model="end" type="datetime-local" :disabled="busy" /></WaoField></template>
      <small v-if="restored">已恢复本机未提交安排</small>
      <p v-if="changedElsewhere" role="alert">任务已被其他操作修改。<WaoButton :disabled="busy" @click="editTask(id,false)">重新读取</WaoButton></p>
      <p v-if="error || draftError" role="alert">{{ error || draftError }}</p>
      <div class="planner-actions"><WaoButton :disabled="busy || changedElsewhere" @click="submit()">{{ busy ? '保存中…' : '保存安排' }}</WaoButton><WaoButton :disabled="busy || changedElsewhere || (!selected.start && !selected.startAt)" @click="submit(true)">取消排期</WaoButton><WaoButton :disabled="busy" @click="closeEditor">收起</WaoButton></div></template>
      <p v-else role="status">任务已完成或不在当前成员范围内。<WaoButton @click="closeEditor">收起</WaoButton></p>
    </div>
    <div class="planner-list" :aria-busy="loading && !candidates.length"><p v-if="candidates.length || !loading" class="hint">{{ candidates.length }} 项</p><p v-if="!loading && !loadError && !candidates.length">{{ query || project!=='*' ? '没有符合筛选的任务' : scope === 'todayOverdue' ? '今日与逾期任务都已清空' : '没有待安排的任务' }}</p>
      <article v-for="task in visible" :key="task.id" class="planner-task" :data-planner-task="task.id" :draggable="!busy" @dragstart="emit('drag',task.id,$event)" @dragend="emit('dragend')">
        <div class="planner-task-head">
          <button class="task-title" @click="emit('open',task.id)">{{ task.title }}</button>
          <span v-if="overdueDaysOf(task) > 0" class="due-badge overdue">逾期 {{ overdueDaysOf(task) }} 天</span>
          <span v-else-if="task.due === todayRef" class="due-badge today">今日到期</span>
        </div>
        <small>{{ projects.find(p=>p.id===task.project)?.name || '收集箱' }} · {{ task.pr }}</small>
        <small>{{ scheduleSummary(task) }}<template v-if="task.due"> · 截止 {{ task.due }}</template></small>
        <div class="planner-task-actions">
          <button
            type="button"
            class="quick-slot-btn"
            :class="{ 'is-scheduled': isTimeboxed(task) }"
            :disabled="busy"
            :aria-label="isTimeboxed(task) ? `将 ${task.title} 重新排入当日空闲时间块` : `将 ${task.title} 排入当日空闲时间块`"
            @click="scheduleIntoFreeSlot(task)"
          >
            <span v-if="isTimeboxed(task)" class="scheduled-dot" aria-hidden="true" />
            <i v-else class="ri-time-line" aria-hidden="true" />
            <span>{{ quickBusyId === task.id ? '排入中…' : (isTimeboxed(task) ? '重排空闲' : '排入空闲') }}</span>
          </button>
          <WaoButton :disabled="busy" @click="editTask(task.id)">自选时间</WaoButton>
        </div>
      </article>
      <WaoButton v-if="visible.length<candidates.length" @click="count+=50">继续显示 {{ Math.min(50,candidates.length-visible.length) }} 项</WaoButton>
    </div>
  </aside>
</template>
<style scoped>
.calendar-task-planner { flex:0 0 320px; width:320px; min-width:0; max-height:100%; overflow:auto; box-sizing:border-box; border:1px solid var(--wao-line); border-radius:var(--wao-radius-card); padding:var(--wao-space-2); color:var(--wao-text); background:var(--wao-bg-card); font:400 var(--wao-font-body)/1.5 var(--wao-font); }
header,.planner-actions { display:flex; align-items:center; justify-content:space-between; gap:var(--wao-space-1); flex-wrap:wrap; } header strong { font-size:var(--wao-font-section); }
.hint,small { color:var(--wao-text-3); font-size:var(--wao-font-caption); } small { display:block; } p { margin-block:var(--wao-space-1); }
.planner-scope-pills { display:flex; align-items:center; gap:var(--wao-space-1); margin-block:var(--wao-space-1); flex-wrap:wrap; }
.scope-pill { display:inline-flex; align-items:center; gap:4px; padding:4px 10px; border:1px solid var(--wao-line-control); border-radius:var(--wao-radius-pill); background:var(--wao-bg-card); color:var(--wao-text-2); font:500 var(--wao-font-caption)/1.4 var(--wao-font); cursor:pointer; white-space:nowrap; }
.scope-pill:hover { background:var(--wao-bg-hover); }
.scope-pill.active { border-color:var(--wao-primary-line); background:var(--wao-primary-soft); color:var(--wao-primary-text); }
.scope-count { padding:0 5px; border-radius:var(--wao-radius-pill); background:var(--wao-bg-card); color:var(--wao-primary-text); font-size:var(--wao-font-caption); }
.planner-filters { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:var(--wao-space-1); } .planner-query { grid-column:span 1; }
label { display:grid; min-width:0; gap:4px; font-size:var(--wao-font-help); } input,select { width:100%; min-width:0; box-sizing:border-box; padding:var(--wao-space-1); border:1px solid var(--wao-line-control); border-radius:var(--wao-radius-control); color:var(--wao-text); background:var(--wao-bg-card); font:inherit; }
.planner-quick-notice { display:flex; align-items:center; justify-content:space-between; gap:var(--wao-space-1); margin-top:var(--wao-space-1); padding:var(--wao-space-1); border:1px solid var(--wao-success-line); border-radius:var(--wao-radius-control); background:var(--wao-success-bg); color:var(--wao-success-strong); font-size:var(--wao-font-caption); }
.notice-text { display:inline-flex; align-items:center; gap:4px; font-weight:500; }
.notice-undo { border:1px solid var(--wao-success-line); border-radius:var(--wao-radius-control); background:var(--wao-bg-card); color:var(--wao-success-strong); padding:2px 8px; font:500 var(--wao-font-caption)/1.4 var(--wao-font); cursor:pointer; }
.notice-undo:hover { background:var(--wao-bg-hover); }
.planner-quick-error { color:var(--wao-danger-strong); font-size:var(--wao-font-caption); }
.planner-editor { display:grid; gap:var(--wao-space-1); padding-block:var(--wao-space-2); border-block:1px solid var(--wao-line); margin-top:var(--wao-space-2); } .planner-editor strong { overflow-wrap:anywhere; }
.planner-task { padding-block:var(--wao-space-1); border-bottom:1px solid var(--wao-line); }
.planner-task-head { display:flex; align-items:flex-start; justify-content:space-between; gap:var(--wao-space-1); }
.due-badge { flex:none; padding:1px 6px; border-radius:var(--wao-radius-pill); font-size:var(--wao-font-caption); font-weight:500; line-height:1.4; white-space:nowrap; }
.due-badge.overdue { border:1px solid var(--wao-danger-line); background:var(--wao-danger-bg); color:var(--wao-danger-strong); }
.due-badge.today { border:1px solid var(--wao-warning-line); background:var(--wao-warning-bg); color:var(--wao-warning-strong); }
.planner-task-actions { display:flex; align-items:center; justify-content:flex-end; gap:var(--wao-space-1); margin-top:6px; }
.quick-slot-btn { display:inline-flex; align-items:center; gap:4px; padding:4px 10px; border:1px solid var(--wao-primary-line); border-radius:var(--wao-radius-control); background:var(--wao-primary-soft); color:var(--wao-primary-text); font:500 var(--wao-font-caption)/1.4 var(--wao-font); cursor:pointer; white-space:nowrap; }
.quick-slot-btn:hover:not(:disabled) { background:var(--wao-primary-soft-2); }
.quick-slot-btn.is-scheduled { border-color:var(--wao-line-control); background:var(--wao-bg-card); color:var(--wao-text-2); }
.quick-slot-btn.is-scheduled:hover:not(:disabled) { border-color:var(--wao-primary-line); background:var(--wao-bg-hover); color:var(--wao-primary-text); }
.scheduled-dot { width:6px; height:6px; border-radius:50%; background:var(--wao-success); flex:none; }
.quick-slot-btn:disabled { opacity:0.6; cursor:not-allowed; }
.task-title { display:block; flex:1; min-width:0; padding:0; text-align:left; background:transparent; border:0; color:var(--wao-text); font:inherit; overflow-wrap:anywhere; cursor:pointer; } [role=alert] { color:var(--wao-danger-strong); }
button:focus-visible,input:focus-visible,select:focus-visible { outline:2px solid var(--wao-primary); outline-offset:2px; }
@media(max-width:900px) { .calendar-task-planner { width:auto; flex:none; max-height:55dvh; } }
@container app-main (max-width:900px) { .calendar-task-planner { width:auto; flex:none; max-height:55dvh; } }
@media(pointer:coarse) { input,select,.task-title,.scope-pill,.quick-slot-btn { min-height:44px; } }
</style>
