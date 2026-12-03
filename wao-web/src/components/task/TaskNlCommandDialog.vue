<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoCard from '@/components/ui/WaoCard.vue'
import WaoField from '@/components/ui/WaoField.vue'
import { fetchAiCapabilities, type AiCapability } from '@/api/assistant'
import {
  newTaskNlRequestId,
  waitForTaskNlJob,
  type TaskNlCreateDraft,
  type TaskNlJobStatus,
  type TaskNlMode,
  type TaskNlSubtaskDraft,
  type TaskNlUpdateProposal,
} from '@/api/taskNl'
import { useInputComposition } from '@/composables/inputComposition'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { useTaskLabelsStore } from '@/stores/taskLabels'
import { nowIso } from '@/utils/time'
import type { Priority, Task, TaskStatus, TaskStep } from '@/types'

const props = withDefaults(
  defineProps<{
    mode: TaskNlMode
    defaultProjectId?: string
    defaultProjectName?: string
    taskId?: string
    subId?: string
  }>(),
  {
    defaultProjectId: '',
    defaultProjectName: '收集箱',
    taskId: '',
    subId: '',
  },
)

const emit = defineEmits<{
  close: []
  applied: [payload: { mode: TaskNlMode; createdIds: string[]; taskId?: string }]
}>()

const data = useDataStore()
const session = useSessionStore()
const labels = useTaskLabelsStore()
const composition = useInputComposition()

type Stage = 'input' | 'preview'
interface EditableSubtask extends TaskNlSubtaskDraft {
  checked: boolean
}
interface EditableCreateItem {
  clientTaskId: string
  selected: boolean
  title: string
  project: string
  pr: Priority
  status: TaskStatus
  due: string
  start: string
  startAt: string
  endAt: string
  schedulePeriod: 'MORNING' | 'AFTERNOON' | 'EVENING' | null
  desc: string
  descExpanded: boolean
  tagsText: string
  subtasks: EditableSubtask[]
  newSubTitle: string
  taskPersisted: boolean
  labelsSaved: boolean
  statusState: 'idle' | 'saving' | 'saved' | 'error'
  error: string
}

interface EditableFieldChange {
  field: string
  label: string
  beforeValue: string
  afterValue: string
  clear: boolean
  checked: boolean
}

interface EditableSubtaskUpdate {
  subId: string
  currentTitle: string
  title: string | null
  state: '未开始' | '进行中' | '待验证' | '已完成' | null
  due: string | null
  pr: Priority | null
  checked: boolean
}

interface EditableTagChange {
  name: string
  checked: boolean
}

interface EditableUpdateState {
  taskId: string
  subId: string | null
  baseEditVersion: string | null
  summary: string
  warnings: string[]
  fieldChanges: EditableFieldChange[]
  descriptionChange: {
    checked: boolean
    mode: 'NONE' | 'APPEND' | 'REPLACE'
    text: string
  }
  progressNote: {
    present: boolean
    checked: boolean
    target: 'COMMENT' | 'DESC_APPEND'
    text: string
  }
  subtaskUpdates: EditableSubtaskUpdate[]
  subtaskAdds: EditableSubtask[]
  tagsToAdd: EditableTagChange[]
  tagsToRemove: EditableTagChange[]
  appliedSteps: {
    taskFields: boolean
    labels: boolean
    comment: boolean
  }
}

const stage = ref<Stage>('input')
const instruction = ref('')
const capabilities = ref<AiCapability[]>([])
const capabilitiesLoading = ref(false)
const capabilitiesError = ref('')
const selectedCapabilityId = ref('')
const analyzing = ref(false)
const analyzeStatus = ref<TaskNlJobStatus | ''>('')
const analyzeError = ref('')
const applying = ref(false)
const applyError = ref('')

const createSummary = ref('')
const createWarnings = ref<string[]>([])
const createItems = ref<EditableCreateItem[]>([])
const updateState = ref<EditableUpdateState | null>(null)

let generation = 0
let abortController: AbortController | null = null

const identity = computed(() => `${session.account?.accountId ?? ''}:${session.userId}`)
const draftKey = computed(
  () => `wao-task-nl-draft:${identity.value}:${props.mode}:${props.taskId}:${props.subId}`,
)
const capabilityStorageKey = computed(() => `wao-task-nl-capability:${identity.value}`)

const openProjects = computed(() => data.projects.filter((project) => project.status !== '已完成'))
const targetTask = computed(() => (props.taskId ? data.taskById(props.taskId) : undefined))
const targetSub = computed(() =>
  props.taskId && props.subId ? data.subById(props.taskId, props.subId) : undefined,
)

const dialogTitle = computed(() => {
  if (stage.value === 'preview') {
    if (props.mode === 'CREATE') return 'AI 新建预览'
    const num = targetTask.value?.number != null ? `#${targetTask.value.number} ` : ''
    const title = targetSub.value?.text || targetTask.value?.title || '当前任务'
    return `AI 更新预览 · ${num}${title}`
  }
  return props.mode === 'CREATE' ? 'AI 指令新建任务' : 'AI 指令更新任务'
})

const dialogDescription = computed(() => {
  if (stage.value === 'preview') {
    return props.mode === 'CREATE'
      ? `识别到 ${createItems.value.length} 条任务 · 确认前可勾选或直接修改字段`
      : '只应用勾选的变更；未涉及的字段保持原样'
  }
  return props.mode === 'CREATE'
    ? '描述你想做的事、时间或步骤，AI 会解析为结构化任务供你确认'
    : '录入排期调整、推进结果或状态变化，AI 会对照当前任务生成修改方案'
})

const contextBanner = computed(() => {
  if (props.mode === 'CREATE') {
    const dest = props.defaultProjectName || '收集箱'
    return `默认落入「${dest}」（若指令里提到具体清单会自动匹配）`
  }
  const num = targetSub.value?.number ?? targetTask.value?.number
  const prefix = num != null ? `#${num} ` : ''
  const title = targetSub.value?.text || targetTask.value?.title || '未命名任务'
  return `当前目标${props.subId ? '子任务' : '任务'}：${prefix}${title}`
})

const examples = computed(() =>
  props.mode === 'CREATE'
    ? [
        '明天下午3点对齐需求，周五截止，优先级 P1，拆成整理文档和评审确认两个子任务',
        '本周内完成接口联调并通知测试；另外下周二上午预约体检',
      ]
    : [
        '刚和前端联调完，已定位根因，状态改进行中，截止日期延到下周五',
        '已完成，补充结论评论，把剩余子任务标为已完成',
      ],
)

const selectedCapability = computed(() =>
  capabilities.value.find((item) => item.id === selectedCapabilityId.value),
)
const hasAvailableCapability = computed(() =>
  capabilities.value.some((item) => item.id === selectedCapabilityId.value && item.available),
)

const updateConflict = computed(() => {
  if (props.mode !== 'UPDATE' || !updateState.value || !targetTask.value) return ''
  if (data.taskConflicts[targetTask.value.id]) {
    return '该任务在另一窗口已有版本冲突，请先处理冲突后再应用 AI 更新。'
  }
  if (
    updateState.value.baseEditVersion &&
    targetTask.value.editVersion &&
    updateState.value.baseEditVersion !== targetTask.value.editVersion
  ) {
    return '解析期间任务已被更新，为避免覆盖最新内容，请返回重新解析或刷新任务后核对。'
  }
  return ''
})

const selectedCreatePendingCount = computed(
  () => createItems.value.filter((item) => item.selected && item.statusState !== 'saved').length,
)

const selectedUpdateChangeCount = computed(() => {
  const state = updateState.value
  if (!state) return 0
  let count = 0
  count += state.fieldChanges.filter((item) => item.checked).length
  if (state.descriptionChange.mode !== 'NONE' && state.descriptionChange.checked && state.descriptionChange.text.trim()) {
    count++
  }
  if (state.progressNote.present && state.progressNote.checked && state.progressNote.text.trim()) {
    count++
  }
  count += state.subtaskUpdates.filter((item) => item.checked).length
  count += state.subtaskAdds.filter((item) => item.checked && item.title.trim()).length
  count += state.tagsToAdd.filter((item) => item.checked).length
  count += state.tagsToRemove.filter((item) => item.checked).length
  return count
})

const hasAnyAppliedUpdateStep = computed(() => {
  const steps = updateState.value?.appliedSteps
  return !!steps && (steps.taskFields || steps.labels || steps.comment)
})

function cancelAnalyze() {
  abortController?.abort()
  abortController = null
  analyzing.value = false
  analyzeStatus.value = ''
}

function resetAllState() {
  generation++
  cancelAnalyze()
  stage.value = 'input'
  analyzeError.value = ''
  applyError.value = ''
  applying.value = false
  createSummary.value = ''
  createWarnings.value = []
  createItems.value = []
  updateState.value = null
}

function loadDraft() {
  try {
    instruction.value = localStorage.getItem(draftKey.value) ?? ''
  } catch {
    instruction.value = ''
  }
}

function saveDraft() {
  try {
    if (instruction.value) localStorage.setItem(draftKey.value, instruction.value)
    else localStorage.removeItem(draftKey.value)
  } catch {
    /* 忽略本机存储限额错误，不阻断用户输入 */
  }
}

function clearDraft() {
  try {
    localStorage.removeItem(draftKey.value)
  } catch {
    /* 忽略 */
  }
}

async function loadCapabilities() {
  const currentGen = generation
  capabilitiesLoading.value = true
  capabilitiesError.value = ''
  try {
    const list = await fetchAiCapabilities()
    if (currentGen !== generation) return
    capabilities.value = list
    let savedId = ''
    try {
      savedId = localStorage.getItem(capabilityStorageKey.value) ?? ''
    } catch {
      savedId = ''
    }
    const remembered = list.find((item) => item.id === savedId && item.available)
    const firstAvailable = list.find((item) => item.available)
    selectedCapabilityId.value = remembered?.id ?? firstAvailable?.id ?? list[0]?.id ?? ''
  } catch {
    if (currentGen !== generation) return
    capabilities.value = []
    selectedCapabilityId.value = ''
    capabilitiesError.value = 'AI 能力列表读取失败，请检查网络连接后重试'
  } finally {
    if (currentGen === generation) capabilitiesLoading.value = false
  }
}

watch(
  selectedCapabilityId,
  (value) => {
    if (!value) return
    try {
      localStorage.setItem(capabilityStorageKey.value, value)
    } catch {
      /* 忽略 */
    }
  },
)

watch(
  draftKey,
  () => {
    resetAllState()
    loadDraft()
    void loadCapabilities()
  },
  { immediate: true, flush: 'sync' },
)

watch(instruction, saveDraft)

onBeforeUnmount(() => {
  generation++
  cancelAnalyze()
})

function handleTextareaKeydown(event: KeyboardEvent) {
  if (composition.guard(event)) return
  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && !analyzing.value) {
    event.preventDefault()
    void analyze()
  }
}

function fillExample(text: string) {
  if (analyzing.value) return
  instruction.value = text
}

function uidLike(prefix: string) {
  return `${prefix}${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`
}

function toEditableCreateItem(draft: TaskNlCreateDraft): EditableCreateItem {
  return {
    clientTaskId: uidLike('t'),
    selected: true,
    title: draft.title,
    project: draft.project || '',
    pr: draft.pr || 'P2',
    status: draft.status || '待办',
    due: draft.due || '',
    start: draft.start || '',
    startAt: draft.startAt || '',
    endAt: draft.endAt || '',
    schedulePeriod: draft.schedulePeriod ?? null,
    desc: draft.desc || '',
    descExpanded: !!draft.desc,
    tagsText: draft.tags.join(', '),
    subtasks: draft.subtasks.map((sub) => ({ ...sub, checked: true })),
    newSubTitle: '',
    taskPersisted: false,
    labelsSaved: false,
    statusState: 'idle',
    error: '',
  }
}

function toEditableUpdateState(proposal: TaskNlUpdateProposal): EditableUpdateState {
  const hasProgress = !!proposal.progressNote?.text?.trim()
  return {
    taskId: proposal.taskId,
    subId: proposal.subId,
    baseEditVersion: proposal.baseEditVersion,
    summary: proposal.summary,
    warnings: proposal.warnings,
    fieldChanges: proposal.fieldChanges.map((item) => ({ ...item, checked: true })),
    descriptionChange: {
      checked: proposal.descriptionChange.mode !== 'NONE' && !!proposal.descriptionChange.text.trim(),
      mode: proposal.descriptionChange.mode,
      text: proposal.descriptionChange.text,
    },
    progressNote: {
      present: hasProgress,
      checked: hasProgress,
      target: proposal.progressNote?.defaultTarget ?? 'COMMENT',
      text: proposal.progressNote?.text ?? '',
    },
    subtaskUpdates: proposal.subtaskUpdates.map((item) => ({ ...item, checked: true })),
    subtaskAdds: proposal.subtaskAdds.map((item) => ({ ...item, checked: true })),
    tagsToAdd: proposal.tagsToAdd.map((name) => ({ name, checked: true })),
    tagsToRemove: proposal.tagsToRemove.map((name) => ({ name, checked: true })),
    appliedSteps: {
      taskFields: false,
      labels: false,
      comment: false,
    },
  }
}

async function analyze() {
  const text = instruction.value.trim()
  if (!text || analyzing.value || !hasAvailableCapability.value) return
  const currentGen = generation
  cancelAnalyze()
  const controller = new AbortController()
  abortController = controller
  analyzing.value = true
  analyzeStatus.value = 'QUEUED'
  analyzeError.value = ''
  applyError.value = ''
  try {
    const result = await waitForTaskNlJob(
      {
        requestId: newTaskNlRequestId(),
        mode: props.mode,
        instruction: text,
        taskId: props.mode === 'UPDATE' ? props.taskId : null,
        subId: props.mode === 'UPDATE' && props.subId ? props.subId : null,
        defaultProjectId: props.mode === 'CREATE' ? props.defaultProjectId : '',
        aiCapabilityId: selectedCapabilityId.value,
      },
      {
        signal: controller.signal,
        onStatus: (job) => {
          if (currentGen === generation) analyzeStatus.value = job.status
        },
      },
    )
    if (currentGen !== generation) return
    if (props.mode === 'CREATE' && result.createProposal) {
      createSummary.value = result.createProposal.summary
      createWarnings.value = result.createProposal.warnings
      createItems.value = result.createProposal.tasks.map(toEditableCreateItem)
      stage.value = 'preview'
    } else if (props.mode === 'UPDATE' && result.updateProposal) {
      updateState.value = toEditableUpdateState(result.updateProposal)
      stage.value = 'preview'
    } else {
      analyzeError.value = 'AI 未返回可应用的提案，请重试'
    }
  } catch (error) {
    if (currentGen !== generation) return
    if (error instanceof Error && error.name === 'AbortError') return
    analyzeError.value = error instanceof Error ? error.message : 'AI 解析失败，原文已保留，请重试'
  } finally {
    if (currentGen === generation) {
      abortController = null
      analyzing.value = false
      analyzeStatus.value = ''
    }
  }
}

function addInlineSubtask(item: EditableCreateItem) {
  const title = item.newSubTitle.trim()
  if (!title || item.statusState === 'saved') return
  item.subtasks.push({ title, pr: 'P2', due: '', done: false, checked: true })
  item.newSubTitle = ''
}

function removeInlineSubtask(item: EditableCreateItem, idx: number) {
  if (item.statusState === 'saved') return
  item.subtasks.splice(idx, 1)
}

function parseTags(raw: string): string[] {
  return [...new Set(raw.split(/[,，\n]/).map((tag) => tag.trim().replace(/^#+/, '')).filter(Boolean))]
}

function formatCreateScheduleDisplay(item: EditableCreateItem) {
  if (item.startAt) {
    return item.endAt ? `${item.startAt.replace('T', ' ')} ~ ${item.endAt.slice(11, 16)}` : item.startAt.replace('T', ' ')
  }
  if (item.start) {
    const period = item.schedulePeriod === 'MORNING' ? ' · 早晨' : item.schedulePeriod === 'AFTERNOON' ? ' · 下午' : item.schedulePeriod === 'EVENING' ? ' · 晚上' : ''
    return `${item.start}${period}`
  }
  return ''
}

function displayFieldValue(field: string, value: string, clear: boolean): string {
  if (clear || !value) {
    if (field === 'project') return '收集箱'
    if (field === 'waiting') return '无'
    return '未设置'
  }
  if (field === 'project') {
    return openProjects.value.find((p) => p.id === value)?.name ?? value
  }
  if (field === 'schedulePeriod') {
    return value === 'MORNING' ? '早晨' : value === 'AFTERNOON' ? '下午' : value === 'EVENING' ? '晚上' : value
  }
  if (field === 'startAt' || field === 'endAt') return value.replace('T', ' ')
  return value
}

async function applyCreate() {
  if (applying.value) return
  const candidates = createItems.value.filter((item) => item.selected && item.statusState !== 'saved')
  if (!candidates.length) return
  const currentGen = generation
  applying.value = true
  applyError.value = ''
  const createdIds: string[] = createItems.value
    .filter((item) => item.statusState === 'saved')
    .map((item) => item.clientTaskId)

  try {
    for (const item of candidates) {
      if (currentGen !== generation) return
      const title = item.title.trim()
      if (!title) {
        item.statusState = 'error'
        item.error = '任务标题不能为空'
        continue
      }
      if (item.startAt && item.endAt && item.endAt <= item.startAt) {
        item.statusState = 'error'
        item.error = '结束时间必须晚于开始时间'
        continue
      }
      item.statusState = 'saving'
      item.error = ''
      try {
        const tagList = parseTags(item.tagsText)
        if (tagList.length > 20 || tagList.some((tag) => tag.length > 40)) {
          throw new Error('最多 20 个标签，每个不超过 40 字')
        }
        if (!item.taskPersisted) {
          const subs: TaskStep[] = item.subtasks
            .filter((sub) => sub.checked && sub.title.trim())
            .map((sub) => ({
              id: uidLike('s'),
              text: sub.title.trim(),
              done: sub.done,
              pr: sub.pr || 'P2',
              due: sub.due || '',
              owner: session.userId,
              createdBy: session.userId,
              createdAt: nowIso(),
              desc: '',
              images: [],
            }))
          const startDate = item.startAt ? item.startAt.slice(0, 10) : item.start
          const existing = data.taskById(item.clientTaskId)
          if (existing) {
            await data.flushTask(existing.id)
            if (data.taskSaveState(existing.id) !== 'saved') {
              throw new Error(data.taskSaveError(existing.id) || '任务保存失败，请重试')
            }
          } else {
            const res = await data.addTask(
              {
                title,
                project: item.project,
                pr: item.pr,
                status: item.status,
                owner: session.userId,
                due: item.due || '',
                start: startDate || '',
                startAt: item.startAt || null,
                endAt: item.startAt ? item.endAt || null : null,
                schedulePeriod: item.startAt ? null : startDate ? item.schedulePeriod : null,
                desc: item.desc || '',
                images: [],
                groupId: '',
                subs,
              },
              item.clientTaskId,
            )
            if (!res.persisted) {
              throw new Error(data.taskSaveError(item.clientTaskId) || '任务未能落库，请重试')
            }
          }
          if (currentGen !== generation) return
          item.taskPersisted = true
        }
        if (tagList.length && !item.labelsSaved) {
          if (!labels.ready) await labels.load()
          if (currentGen !== generation) return
          if (!labels.ready) throw new Error('任务已创建，但标签读取失败，请重试')
          await labels.save({ ...labels.get(item.clientTaskId), tags: tagList })
          if (currentGen !== generation) return
        }
        item.labelsSaved = true
        item.statusState = 'saved'
        createdIds.push(item.clientTaskId)
      } catch (error) {
        if (currentGen !== generation) return
        item.statusState = 'error'
        item.error = error instanceof Error ? error.message : '创建失败，请重试'
      }
    }

    if (currentGen !== generation) return
    const hasPending = createItems.value.some((item) => item.selected && item.statusState !== 'saved')
    if (hasPending) {
      applyError.value = '部分任务未能完成创建，已创建条目已锁定，请修改或重试失败项。'
      return
    }
    clearDraft()
    emit('applied', { mode: 'CREATE', createdIds })
  } finally {
    if (currentGen === generation) applying.value = false
  }
}

async function applyUpdate() {
  const state = updateState.value
  const task = targetTask.value
  if (!state || !task || applying.value || updateConflict.value) return
  const currentGen = generation
  applying.value = true
  applyError.value = ''

  try {
    await data.flushTask(task.id)
    if (currentGen !== generation) return
    if (data.taskSaveState(task.id) === 'error') {
      throw new Error(data.taskSaveError(task.id) || '请先解决任务当前的保存错误后再应用 AI 更新')
    }

    const isSub = !!state.subId
    const hasFieldChange = state.fieldChanges.some((item) => item.checked)
    const hasDescChange =
      state.descriptionChange.mode !== 'NONE' && state.descriptionChange.checked && !!state.descriptionChange.text.trim()
    const appendProgressToDesc =
      state.progressNote.present &&
      state.progressNote.checked &&
      state.progressNote.target === 'DESC_APPEND' &&
      !!state.progressNote.text.trim()
    const hasSubUpdates = state.subtaskUpdates.some((item) => item.checked)
    const hasSubAdds = state.subtaskAdds.some((item) => item.checked && item.title.trim())

    if (!state.appliedSteps.taskFields && (hasFieldChange || hasDescChange || appendProgressToDesc || hasSubUpdates || hasSubAdds)) {
      if (isSub && state.subId) {
        const sub = data.subById(task.id, state.subId)
        if (!sub) throw new Error('子任务已不存在，请刷新任务后重试')
        const subPatch: Partial<TaskStep> = {}
        for (const change of state.fieldChanges) {
          if (!change.checked) continue
          if (change.field === 'title') subPatch.text = change.afterValue
          else if (change.field === 'pr') subPatch.pr = (change.afterValue as Priority) || undefined
          else if (change.field === 'due') subPatch.due = change.clear ? '' : change.afterValue
          else if (change.field === 'startAt') subPatch.startAt = change.clear ? null : change.afterValue
          else if (change.field === 'endAt') subPatch.endAt = change.clear ? null : change.afterValue
          else if (change.field === 'status') {
            data.setSubState(task.id, state.subId, change.afterValue as '未开始' | '进行中' | '待验证' | '已完成')
          }
        }
        let nextSubDesc = sub.desc ?? ''
        if (hasDescChange) {
          nextSubDesc =
            state.descriptionChange.mode === 'REPLACE'
              ? state.descriptionChange.text.trim()
              : nextSubDesc.trim()
                ? `${nextSubDesc.trimEnd()}\n\n${state.descriptionChange.text.trim()}`
                : state.descriptionChange.text.trim()
        }
        if (appendProgressToDesc) {
          const noteText = state.progressNote.text.trim()
          nextSubDesc = nextSubDesc.trim() ? `${nextSubDesc.trimEnd()}\n\n${noteText}` : noteText
        }
        if (nextSubDesc !== (sub.desc ?? '')) subPatch.desc = nextSubDesc
        if (Object.keys(subPatch).length > 0) data.updateSub(task.id, state.subId, subPatch)
        for (const subAdd of state.subtaskAdds) {
          if (!subAdd.checked || !subAdd.title.trim()) continue
          const createdSubId = data.addSub(task.id, subAdd.title.trim(), state.subId)
          if (createdSubId && (subAdd.pr !== 'P2' || subAdd.due || subAdd.done)) {
            data.updateSub(task.id, createdSubId, {
              pr: subAdd.pr,
              due: subAdd.due || '',
              done: subAdd.done,
            })
          }
        }
      } else {
        const patch: Partial<Task> = {}
        for (const change of state.fieldChanges) {
          if (!change.checked) continue
          switch (change.field) {
            case 'title':
              patch.title = change.afterValue
              break
            case 'status':
              patch.status = change.afterValue as TaskStatus
              break
            case 'pr':
              patch.pr = change.afterValue as Priority
              break
            case 'due':
              patch.due = change.clear ? '' : change.afterValue
              break
            case 'start':
              patch.start = change.clear ? '' : change.afterValue
              break
            case 'startAt':
              patch.startAt = change.clear ? null : change.afterValue
              break
            case 'endAt':
              patch.endAt = change.clear ? null : change.afterValue
              break
            case 'schedulePeriod':
              patch.schedulePeriod = change.clear
                ? null
                : (change.afterValue as 'MORNING' | 'AFTERNOON' | 'EVENING')
              break
            case 'waiting':
              patch.waiting = change.clear ? '' : change.afterValue
              break
            case 'project':
              patch.project = change.clear ? '' : change.afterValue
              break
          }
        }
        let nextDesc = task.desc ?? ''
        if (hasDescChange) {
          nextDesc =
            state.descriptionChange.mode === 'REPLACE'
              ? state.descriptionChange.text.trim()
              : nextDesc.trim()
                ? `${nextDesc.trimEnd()}\n\n${state.descriptionChange.text.trim()}`
                : state.descriptionChange.text.trim()
        }
        if (appendProgressToDesc) {
          const noteText = state.progressNote.text.trim()
          nextDesc = nextDesc.trim() ? `${nextDesc.trimEnd()}\n\n${noteText}` : noteText
        }
        if (nextDesc !== (task.desc ?? '')) patch.desc = nextDesc
        if (Object.keys(patch).length > 0) {
          data.patchTask(task.id, patch, '通过 AI 指令更新了任务')
        }
        for (const subUpd of state.subtaskUpdates) {
          if (!subUpd.checked) continue
          if (subUpd.state) {
            data.setSubState(task.id, subUpd.subId, subUpd.state)
          }
          const subPatch: Partial<TaskStep> = {}
          if (subUpd.title !== null) subPatch.text = subUpd.title
          if (subUpd.due !== null) subPatch.due = subUpd.due
          if (subUpd.pr !== null) subPatch.pr = subUpd.pr
          if (Object.keys(subPatch).length > 0) {
            data.updateSub(task.id, subUpd.subId, subPatch)
          }
        }
        for (const subAdd of state.subtaskAdds) {
          if (!subAdd.checked || !subAdd.title.trim()) continue
          const createdSubId = data.addSub(task.id, subAdd.title.trim())
          if (createdSubId && (subAdd.pr !== 'P2' || subAdd.due || subAdd.done)) {
            data.updateSub(task.id, createdSubId, {
              pr: subAdd.pr,
              due: subAdd.due || '',
              done: subAdd.done,
            })
          }
        }
      }
      await data.flushTask(task.id)
      if (currentGen !== generation) return
      if (data.taskSaveState(task.id) !== 'saved') {
        throw new Error(data.taskSaveError(task.id) || '任务修改保存失败，请重试')
      }
      state.appliedSteps.taskFields = true
    }

    const addTags = state.tagsToAdd.filter((item) => item.checked).map((item) => item.name)
    const removeTags = new Set(state.tagsToRemove.filter((item) => item.checked).map((item) => item.name))
    if (!state.appliedSteps.labels && (addTags.length || removeTags.size)) {
      if (!labels.ready) await labels.load()
      if (currentGen !== generation) return
      if (!labels.ready) throw new Error('标签数据读取失败，请重试')
      const current = labels.get(task.id, state.subId ?? '')
      const nextTags = [...new Set([...current.tags.filter((tag) => !removeTags.has(tag)), ...addTags])]
      if (nextTags.length > 20) throw new Error('任务标签最多 20 个，请取消部分新增标签后重试')
      await labels.save({ ...current, tags: nextTags })
      if (currentGen !== generation) return
      state.appliedSteps.labels = true
    }

    const commentText = state.progressNote.text.trim()
    if (
      !state.appliedSteps.comment &&
      state.progressNote.present &&
      state.progressNote.checked &&
      state.progressNote.target === 'COMMENT' &&
      commentText
    ) {
      if (isSub && state.subId) {
        const sub = data.subById(task.id, state.subId)
        if (!sub) throw new Error('子任务已不存在，无法发送评论')
        const comments = [
          ...(sub.comments ?? []),
          { id: uidLike('c'), who: session.userId, time: nowIso(), text: commentText },
        ]
        data.updateSub(task.id, state.subId, { comments })
        await data.flushTask(task.id)
        if (currentGen !== generation) return
        if (data.taskSaveState(task.id) !== 'saved') {
          throw new Error(data.taskSaveError(task.id) || '子任务评论保存失败，请重试')
        }
      } else {
        const ok = await data.addTaskComment(task.id, commentText)
        if (currentGen !== generation) return
        if (!ok) throw new Error('任务评论发送失败，请重试')
      }
      state.appliedSteps.comment = true
    }

    clearDraft()
    emit('applied', { mode: 'UPDATE', createdIds: [], taskId: task.id })
  } catch (error) {
    if (currentGen !== generation) return
    applyError.value = error instanceof Error ? error.message : '更新应用失败，请重试'
  } finally {
    if (currentGen === generation) applying.value = false
  }
}

function handleClose() {
  if (applying.value) return
  cancelAnalyze()
  emit('close')
}
</script>

<template>
  <SettingsDialogShell
    :title="dialogTitle"
    :description="dialogDescription"
    icon="ri-sparkling-2-line"
    width="700px"
    height="min(720px, calc(100dvh - 48px))"
    :close-disabled="applying"
    @close="handleClose"
  >
    <div class="task-nl-dialog">
      <div class="context-bar">
        <i class="ri-compass-3-line" aria-hidden="true" />
        <span>{{ contextBanner }}</span>
      </div>

      <template v-if="stage === 'input'">
        <div class="input-header">
          <span class="input-label">自然语言指令</span>
          <label class="capability-picker">
            <span>AI 能力</span>
            <select
              v-model="selectedCapabilityId"
              aria-label="选择 AI 能力"
              :disabled="analyzing || capabilitiesLoading || !capabilities.length"
            >
              <option v-if="!capabilities.length" value="">
                {{ capabilitiesLoading ? '正在读取…' : '暂无可用能力' }}
              </option>
              <option v-for="cap in capabilities" :key="cap.id" :value="cap.id">
                {{ cap.label }}{{ cap.available ? '' : '（不可用）' }}
              </option>
            </select>
          </label>
        </div>

        <p v-if="capabilitiesError" class="banner banner-danger" role="alert">
          <i class="ri-error-warning-line" aria-hidden="true" />
          <span>{{ capabilitiesError }}</span>
          <WaoButton variant="ghost" @click="loadCapabilities">重试</WaoButton>
        </p>

        <p v-else-if="!capabilitiesLoading && !hasAvailableCapability" class="banner banner-warning" role="status">
          <i class="ri-alert-line" aria-hidden="true" />
          <span>{{ selectedCapability?.message || '当前未检测到可用的本机 Codex 或已获准的服务端 AI API，请在设置中配置后使用。' }}</span>
        </p>

        <WaoField
          label="输入任务描述、排期变化或进展情况"
          :hint="'支持 Ctrl/⌘ + Enter 提交；解析前不会改动任何任务数据'"
        >
          <template #default="{ id, describedBy }">
            <textarea
              :id="id"
              v-model="instruction"
              :aria-describedby="describedBy"
              rows="5"
              maxlength="4000"
              :readonly="analyzing"
              :placeholder="mode === 'CREATE'
                ? '例如：明天下午3点前完成登录态排查并给测试反馈，优先级 P1，拆成复现问题和补充回归用例两个子任务…'
                : '例如：刚和前端联调完，已定位根因，状态改进行中，截止日期延到下周五…'"
              @compositionstart="composition.start"
              @compositionend="composition.end"
              @keydown="handleTextareaKeydown"
            />
          </template>
        </WaoField>

        <div class="examples-row">
          <span class="examples-title">示例：</span>
          <button
            v-for="sample in examples"
            :key="sample"
            type="button"
            class="example-chip"
            :disabled="analyzing"
            @click="fillExample(sample)"
          >
            {{ sample }}
          </button>
        </div>

        <div v-if="analyzing" class="banner banner-progress" role="status">
          <i class="ri-loader-4-line spin" aria-hidden="true" />
          <span>
            {{ analyzeStatus === 'RUNNING' ? '正在分析自然语言并生成结构化方案…' : '正在提交给 AI 分析…' }}
            （{{ selectedCapability?.label || 'AI 助手' }}）
          </span>
          <WaoButton variant="ghost" @click="cancelAnalyze">取消分析</WaoButton>
        </div>

        <p v-if="analyzeError" class="banner banner-danger" role="alert">
          <i class="ri-error-warning-line" aria-hidden="true" />
          <span>{{ analyzeError }}</span>
        </p>
      </template>

      <template v-else-if="stage === 'preview' && mode === 'CREATE'">
        <div class="summary-box">
          <strong>AI 理解摘要：</strong>{{ createSummary }}
        </div>

        <div v-if="createWarnings.length" class="banner banner-warning" role="status">
          <i class="ri-alert-line" aria-hidden="true" />
          <ul>
            <li v-for="warning in createWarnings" :key="warning">{{ warning }}</li>
          </ul>
        </div>

        <p v-if="applyError" class="banner banner-danger" role="alert">
          <i class="ri-error-warning-line" aria-hidden="true" />
          <span>{{ applyError }}</span>
        </p>

        <div class="proposal-list">
          <WaoCard v-for="(item, index) in createItems" :key="item.clientTaskId" class="create-card">
            <div class="create-card-head">
              <label class="check-label">
                <input
                  v-model="item.selected"
                  type="checkbox"
                  :disabled="applying || item.statusState === 'saved'"
                />
                <span>任务 {{ index + 1 }}</span>
              </label>
              <span class="state-pill" :class="`state-${item.statusState}`">
                {{
                  item.statusState === 'saved'
                    ? '已创建'
                    : item.statusState === 'saving'
                      ? '创建中…'
                      : item.statusState === 'error'
                        ? '创建失败'
                        : '待创建'
                }}
              </span>
            </div>

            <p v-if="item.error" class="item-error" role="alert">{{ item.error }}</p>

            <div class="create-grid">
              <label class="full-row">
                <span>标题</span>
                <input
                  v-model="item.title"
                  type="text"
                  maxlength="200"
                  :disabled="applying || item.statusState === 'saved'"
                />
              </label>
              <label>
                <span>所属清单</span>
                <select v-model="item.project" :disabled="applying || item.statusState === 'saved'">
                  <option value="">收集箱</option>
                  <option v-for="proj in openProjects" :key="proj.id" :value="proj.id">
                    {{ proj.name }}
                  </option>
                </select>
              </label>
              <label>
                <span>优先级</span>
                <select v-model="item.pr" :disabled="applying || item.statusState === 'saved'">
                  <option v-for="p in ['P0', 'P1', 'P2', 'P3']" :key="p" :value="p">{{ p }}</option>
                </select>
              </label>
              <label>
                <span>状态</span>
                <select v-model="item.status" :disabled="applying || item.statusState === 'saved'">
                  <option value="待办">待办</option>
                  <option value="进行中">进行中</option>
                  <option value="待验证">待验证</option>
                  <option value="已完成">已完成</option>
                </select>
              </label>
              <label>
                <span>截止日期</span>
                <input
                  v-model="item.due"
                  type="date"
                  :disabled="applying || item.statusState === 'saved'"
                />
              </label>
              <label>
                <span>执行日期</span>
                <input
                  v-model="item.start"
                  type="date"
                  :disabled="applying || item.statusState === 'saved' || !!item.startAt"
                />
              </label>
              <label>
                <span>执行时段（精确）</span>
                <div class="datetime-pair">
                  <input
                    v-model="item.startAt"
                    type="datetime-local"
                    aria-label="开始时间"
                    :disabled="applying || item.statusState === 'saved'"
                  />
                  <input
                    v-model="item.endAt"
                    type="datetime-local"
                    aria-label="结束时间"
                    :disabled="applying || item.statusState === 'saved' || !item.startAt"
                  />
                </div>
              </label>
              <label class="full-row">
                <span>标签（逗号分隔）</span>
                <input
                  v-model="item.tagsText"
                  type="text"
                  placeholder="例如：排查, 登录态"
                  :disabled="applying || item.statusState === 'saved'"
                />
              </label>
            </div>

            <div v-if="formatCreateScheduleDisplay(item)" class="schedule-summary">
              执行安排：{{ formatCreateScheduleDisplay(item) }}（上海时间）
            </div>

            <div class="subtask-block">
              <div class="subtask-head">
                <span>内嵌子任务（{{ item.subtasks.filter((s) => s.checked).length }}）</span>
              </div>
              <div v-for="(sub, subIdx) in item.subtasks" :key="subIdx" class="subtask-row">
                <input
                  v-model="sub.checked"
                  type="checkbox"
                  :aria-label="`勾选子任务 ${sub.title}`"
                  :disabled="applying || item.statusState === 'saved'"
                />
                <input
                  v-model="sub.title"
                  type="text"
                  class="sub-title-input"
                  :disabled="applying || item.statusState === 'saved'"
                />
                <span v-if="sub.due" class="sub-due">{{ sub.due }}</span>
                <button
                  type="button"
                  class="icon-mini"
                  aria-label="移除子任务"
                  :disabled="applying || item.statusState === 'saved'"
                  @click="removeInlineSubtask(item, subIdx)"
                >
                  <i class="ri-close-line" aria-hidden="true" />
                </button>
              </div>
              <div v-if="item.statusState !== 'saved'" class="add-sub-row">
                <input
                  v-model="item.newSubTitle"
                  type="text"
                  placeholder="补充一条子任务，回车添加"
                  :disabled="applying"
                  @keydown.enter.prevent="addInlineSubtask(item)"
                />
                <WaoButton variant="ghost" :disabled="!item.newSubTitle.trim() || applying" @click="addInlineSubtask(item)">
                  添加
                </WaoButton>
              </div>
            </div>

            <details class="desc-details" :open="item.descExpanded">
              <summary @click.prevent="item.descExpanded = !item.descExpanded">
                描述（{{ item.desc ? `${item.desc.length} 字` : '点击展开填写' }}）
              </summary>
              <textarea
                v-model="item.desc"
                rows="3"
                maxlength="4000"
                placeholder="补充任务背景或详细说明…"
                :disabled="applying || item.statusState === 'saved'"
              />
            </details>
          </WaoCard>
        </div>
      </template>

      <template v-else-if="stage === 'preview' && mode === 'UPDATE' && updateState">
        <p v-if="updateConflict" class="banner banner-danger" role="alert">
          <i class="ri-error-warning-line" aria-hidden="true" />
          <span>{{ updateConflict }}</span>
        </p>

        <div class="summary-box">
          <strong>AI 理解摘要：</strong>{{ updateState.summary }}
        </div>

        <div v-if="updateState.warnings.length" class="banner banner-warning" role="status">
          <i class="ri-alert-line" aria-hidden="true" />
          <ul>
            <li v-for="warning in updateState.warnings" :key="warning">{{ warning }}</li>
          </ul>
        </div>

        <p v-if="applyError" class="banner banner-danger" role="alert">
          <i class="ri-error-warning-line" aria-hidden="true" />
          <span>{{ applyError }}</span>
        </p>

        <p
          v-if="
            !updateState.fieldChanges.length &&
            updateState.descriptionChange.mode === 'NONE' &&
            !updateState.progressNote.present &&
            !updateState.subtaskUpdates.length &&
            !updateState.subtaskAdds.length &&
            !updateState.tagsToAdd.length &&
            !updateState.tagsToRemove.length
          "
          class="banner banner-warning"
          role="status"
        >
          <i class="ri-information-line" aria-hidden="true" />
          <span>未从描述中识别出与当前任务不同的变更项，请返回补充或调整指令。</span>
        </p>

        <div class="proposal-list">
          <WaoCard v-if="updateState.fieldChanges.length" class="update-section">
            <h3 class="section-title">字段修改（{{ updateState.fieldChanges.length }} 项）</h3>
            <label
              v-for="change in updateState.fieldChanges"
              :key="change.field"
              class="diff-row"
            >
              <input
                v-model="change.checked"
                type="checkbox"
                :disabled="applying || updateState.appliedSteps.taskFields"
              />
              <span class="diff-label">{{ change.label }}</span>
              <span class="diff-before">{{ change.beforeValue }}</span>
              <i class="ri-arrow-right-line" aria-hidden="true" />
              <span class="diff-after">
                {{ displayFieldValue(change.field, change.afterValue, change.clear) }}
              </span>
            </label>
          </WaoCard>

          <WaoCard v-if="updateState.progressNote.present" class="update-section">
            <div class="section-head">
              <label class="check-label">
                <input
                  v-model="updateState.progressNote.checked"
                  type="checkbox"
                  :disabled="applying || updateState.appliedSteps.comment || (updateState.progressNote.target === 'DESC_APPEND' && updateState.appliedSteps.taskFields)"
                />
                <span class="section-title">阶段进展记录</span>
              </label>
              <span v-if="updateState.appliedSteps.comment" class="state-pill state-saved">已发送</span>
            </div>
            <div class="target-switch" role="radiogroup" aria-label="进展记录落点">
              <label>
                <input
                  v-model="updateState.progressNote.target"
                  type="radio"
                  value="COMMENT"
                  :disabled="applying || updateState.appliedSteps.comment || updateState.appliedSteps.taskFields"
                />
                <span>发送为任务评论（同步刷新跟进记录）</span>
              </label>
              <label>
                <input
                  v-model="updateState.progressNote.target"
                  type="radio"
                  value="DESC_APPEND"
                  :disabled="applying || updateState.appliedSteps.comment || updateState.appliedSteps.taskFields"
                />
                <span>改为追加到描述末尾</span>
              </label>
            </div>
            <textarea
              v-model="updateState.progressNote.text"
              rows="3"
              maxlength="2000"
              aria-label="进展记录正文"
              :disabled="applying || !updateState.progressNote.checked || updateState.appliedSteps.comment"
            />
          </WaoCard>

          <WaoCard v-if="updateState.descriptionChange.mode !== 'NONE'" class="update-section">
            <div class="section-head">
              <label class="check-label">
                <input
                  v-model="updateState.descriptionChange.checked"
                  type="checkbox"
                  :disabled="applying || updateState.appliedSteps.taskFields"
                />
                <span class="section-title">
                  {{ updateState.descriptionChange.mode === 'REPLACE' ? '替换任务描述' : '追加到任务描述' }}
                </span>
              </label>
            </div>
            <textarea
              v-model="updateState.descriptionChange.text"
              rows="3"
              maxlength="4000"
              aria-label="描述变更内容"
              :disabled="applying || !updateState.descriptionChange.checked || updateState.appliedSteps.taskFields"
            />
          </WaoCard>

          <WaoCard
            v-if="updateState.subtaskUpdates.length || updateState.subtaskAdds.length"
            class="update-section"
          >
            <h3 class="section-title">
              子任务变更（{{ updateState.subtaskUpdates.length + updateState.subtaskAdds.length }} 项）
            </h3>
            <label
              v-for="subUpd in updateState.subtaskUpdates"
              :key="subUpd.subId"
              class="sub-change-row"
            >
              <input
                v-model="subUpd.checked"
                type="checkbox"
                :disabled="applying || updateState.appliedSteps.taskFields"
              />
              <span class="change-badge">更新</span>
              <span class="change-text">
                {{ subUpd.currentTitle }}
                <template v-if="subUpd.title"> → 改名为「{{ subUpd.title }}」</template>
                <template v-if="subUpd.state"> · 状态 → {{ subUpd.state }}</template>
                <template v-if="subUpd.due !== null"> · 截止 → {{ subUpd.due || '清除' }}</template>
                <template v-if="subUpd.pr"> · 优先级 → {{ subUpd.pr }}</template>
              </span>
            </label>
            <label
              v-for="(subAdd, idx) in updateState.subtaskAdds"
              :key="`add-${idx}`"
              class="sub-change-row"
            >
              <input
                v-model="subAdd.checked"
                type="checkbox"
                :disabled="applying || updateState.appliedSteps.taskFields"
              />
              <span class="change-badge badge-add">新增</span>
              <span class="change-text">
                {{ subAdd.title }}
                <template v-if="subAdd.pr !== 'P2'"> · {{ subAdd.pr }}</template>
                <template v-if="subAdd.due"> · 截止 {{ subAdd.due }}</template>
              </span>
            </label>
          </WaoCard>

          <WaoCard
            v-if="updateState.tagsToAdd.length || updateState.tagsToRemove.length"
            class="update-section"
          >
            <h3 class="section-title">标签变更</h3>
            <div class="tag-changes">
              <label
                v-for="tag in updateState.tagsToAdd"
                :key="`add-${tag.name}`"
                class="tag-chip tag-add"
              >
                <input
                  v-model="tag.checked"
                  type="checkbox"
                  :disabled="applying || updateState.appliedSteps.labels"
                />
                <span>+ #{{ tag.name }}</span>
              </label>
              <label
                v-for="tag in updateState.tagsToRemove"
                :key="`rem-${tag.name}`"
                class="tag-chip tag-remove"
              >
                <input
                  v-model="tag.checked"
                  type="checkbox"
                  :disabled="applying || updateState.appliedSteps.labels"
                />
                <span>- #{{ tag.name }}</span>
              </label>
            </div>
          </WaoCard>
        </div>
      </template>
    </div>

    <template #footer>
      <template v-if="stage === 'input'">
        <span class="footer-status">
          {{ instruction.trim() ? '本机草稿已保护' : '等待输入' }}
        </span>
        <WaoButton variant="secondary" :disabled="applying" @click="handleClose">取消</WaoButton>
        <WaoButton
          variant="primary"
          :loading="analyzing"
          :disabled="!instruction.trim() || !hasAvailableCapability || analyzing"
          @click="analyze"
        >
          {{ analyzing ? '解析中…' : 'AI 解析' }}
        </WaoButton>
      </template>

      <template v-else-if="stage === 'preview' && mode === 'CREATE'">
        <WaoButton
          variant="ghost"
          :disabled="applying"
          @click="stage = 'input'; applyError = ''"
        >
          ← 返回修改指令
        </WaoButton>
        <span class="footer-status" />
        <WaoButton variant="secondary" :disabled="applying" @click="handleClose">取消</WaoButton>
        <WaoButton
          variant="primary"
          :loading="applying"
          :disabled="applying || selectedCreatePendingCount === 0"
          @click="applyCreate"
        >
          {{
            applying
              ? '创建中…'
              : createItems.some((item) => item.statusState === 'error')
                ? `重试未创建项（${selectedCreatePendingCount} 项）`
                : `确认创建（${selectedCreatePendingCount} 项）`
          }}
        </WaoButton>
      </template>

      <template v-else-if="stage === 'preview' && mode === 'UPDATE'">
        <WaoButton
          variant="ghost"
          :disabled="applying || hasAnyAppliedUpdateStep"
          @click="stage = 'input'; applyError = ''"
        >
          ← 返回修改指令
        </WaoButton>
        <span class="footer-status" />
        <WaoButton variant="secondary" :disabled="applying" @click="handleClose">取消</WaoButton>
        <WaoButton
          variant="primary"
          :loading="applying"
          :disabled="applying || !!updateConflict || selectedUpdateChangeCount === 0"
          @click="applyUpdate"
        >
          {{
            applying
              ? '应用中…'
              : hasAnyAppliedUpdateStep
                ? '重试未完成步骤'
                : `确认应用（${selectedUpdateChangeCount} 项变更）`
          }}
        </WaoButton>
      </template>
    </template>
  </SettingsDialogShell>
</template>

<style scoped>
.task-nl-dialog {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-2);
  padding: var(--wao-space-2);
  color: var(--wao-text);
  font-family: var(--wao-font);
  font-size: var(--wao-font-body);
  line-height: 1.6;
}

.context-bar {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  padding: var(--wao-space-1) var(--wao-space-2);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
}

.input-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
}

.input-label {
  font-weight: var(--wao-weight-heading);
}

.capability-picker {
  display: inline-flex;
  align-items: center;
  gap: var(--wao-space-1);
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
}

.capability-picker select,
.create-grid input,
.create-grid select,
.sub-title-input,
.add-sub-row input,
.desc-details textarea,
.update-section textarea {
  box-sizing: border-box;
  padding: var(--wao-space-1);
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font-family: var(--wao-font);
  font-size: var(--wao-font-body);
  line-height: 1.5;
}

.capability-picker select:focus-visible,
.create-grid input:focus-visible,
.create-grid select:focus-visible,
.sub-title-input:focus-visible,
.add-sub-row input:focus-visible,
.desc-details textarea:focus-visible,
.update-section textarea:focus-visible,
.example-chip:focus-visible,
.icon-mini:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}

.examples-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--wao-space-1);
}

.examples-title {
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
}

.example-chip {
  padding: calc(var(--wao-space-1) / 2) var(--wao-space-1);
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font-family: var(--wao-font);
  font-size: var(--wao-font-help);
  text-align: left;
  cursor: pointer;
}

.example-chip:hover:not(:disabled) {
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  border-color: var(--wao-primary-line);
}

.banner {
  display: flex;
  align-items: flex-start;
  gap: var(--wao-space-1);
  margin: 0;
  padding: var(--wao-space-1) var(--wao-space-2);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  font-size: var(--wao-font-help);
}

.banner ul {
  margin: 0;
  padding-inline-start: var(--wao-space-2);
}

.banner-warning {
  background: var(--wao-warning-bg);
  border-color: var(--wao-warning-line);
  color: var(--wao-warning-strong);
}

.banner-danger {
  background: var(--wao-danger-bg);
  border-color: var(--wao-danger-line);
  color: var(--wao-danger-strong);
}

.banner-progress {
  align-items: center;
  background: var(--wao-primary-tint);
  border-color: var(--wao-primary-line);
  color: var(--wao-primary-text);
}

.summary-box {
  padding: var(--wao-space-1) var(--wao-space-2);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
}

.proposal-list {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-2);
}

.create-card,
.update-section {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-1);
}

.create-card-head,
.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
}

.check-label {
  display: inline-flex;
  align-items: center;
  gap: var(--wao-space-1);
  font-weight: var(--wao-weight-heading);
  cursor: pointer;
}

.state-pill {
  padding: 2px var(--wao-space-1);
  border-radius: var(--wao-radius-pill);
  font-size: var(--wao-font-caption);
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
}

.state-saved {
  background: var(--wao-success-bg);
  color: var(--wao-success-strong);
}

.state-error {
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
}

.item-error {
  margin: 0;
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-help);
}

.create-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--wao-space-1);
}

.create-grid label {
  display: grid;
  gap: 4px;
  min-width: 0;
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
}

.create-grid .full-row {
  grid-column: 1 / -1;
}

.create-grid input,
.create-grid select {
  width: 100%;
  min-width: 0;
}

.datetime-pair {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--wao-space-1);
}

.schedule-summary {
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
}

.subtask-block {
  display: flex;
  flex-direction: column;
  gap: calc(var(--wao-space-1) / 2);
  padding-top: var(--wao-space-1);
  border-top: 1px solid var(--wao-divider);
}

.subtask-head {
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
}

.subtask-row {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
}

.sub-title-input {
  flex: 1;
  min-width: 0;
}

.sub-due {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.icon-mini {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: var(--wao-space-3);
  min-height: var(--wao-space-3);
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-3);
  cursor: pointer;
}

.icon-mini:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-danger-strong);
}

.add-sub-row {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
}

.add-sub-row input {
  flex: 1;
  min-width: 0;
}

.desc-details summary {
  cursor: pointer;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
}

.desc-details textarea,
.update-section textarea {
  width: 100%;
  margin-top: calc(var(--wao-space-1) / 2);
  resize: vertical;
}

.section-title {
  margin: 0;
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
}

.diff-row,
.sub-change-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--wao-space-1);
  padding: calc(var(--wao-space-1) / 2) 0;
  border-bottom: 1px solid var(--wao-divider-2);
  cursor: pointer;
}

.diff-row:last-child,
.sub-change-row:last-child {
  border-bottom: 0;
}

.diff-label {
  min-width: 72px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
}

.diff-before {
  color: var(--wao-text-3);
  text-decoration: line-through;
}

.diff-after {
  padding: 2px var(--wao-space-1);
  border-radius: var(--wao-radius-control);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}

.target-switch {
  display: flex;
  flex-wrap: wrap;
  gap: var(--wao-space-2);
  font-size: var(--wao-font-help);
  color: var(--wao-text-2);
}

.target-switch label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
}

.change-badge {
  padding: 2px var(--wao-space-1);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
}

.badge-add {
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}

.change-text {
  flex: 1;
  min-width: 0;
}

.tag-changes {
  display: flex;
  flex-wrap: wrap;
  gap: var(--wao-space-1);
}

.tag-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px var(--wao-space-1);
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-pill);
  font-size: var(--wao-font-help);
  cursor: pointer;
}

.tag-add {
  background: var(--wao-primary-soft);
  border-color: var(--wao-primary-line);
  color: var(--wao-primary-text);
}

.tag-remove {
  background: var(--wao-danger-bg);
  border-color: var(--wao-danger-line);
  color: var(--wao-danger-strong);
}

.footer-status {
  margin-inline-end: auto;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
}

.spin {
  animation: task-nl-spin 1s linear infinite;
}

@keyframes task-nl-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (max-width: 560px) {
  .create-grid,
  .datetime-pair {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (prefers-reduced-motion: reduce) {
  .spin {
    animation: none;
  }
}
</style>
