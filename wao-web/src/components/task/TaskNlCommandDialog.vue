<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoCard from '@/components/ui/WaoCard.vue'
import WaoField from '@/components/ui/WaoField.vue'
import { fetchAiCapabilities, type AiCapability } from '@/api/assistant'
import {
  newTaskNlRequestId,
  type TaskNlJobResult,
  type TaskNlMode,
  type TaskNlSubtaskDraft,
  type TaskNlUpdateProposal,
} from '@/api/taskNl'
import { useInputComposition } from '@/composables/inputComposition'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { useTaskLabelsStore } from '@/stores/taskLabels'
import { useTaskAlarms } from '@/composables/taskAlarms'
import { useTaskNlQueueStore } from '@/stores/taskNlQueue'
import { nowIso } from '@/utils/time'
import type { Priority, Task, TaskStatus, TaskStep } from '@/types'

const props = withDefaults(
  defineProps<{
    mode: TaskNlMode
    defaultProjectId?: string
    defaultProjectName?: string
    taskId?: string
    subId?: string
    initialInstruction?: string
    reviewJob?: TaskNlJobResult | null
  }>(),
  {
    defaultProjectId: '',
    defaultProjectName: '收集箱',
    taskId: '',
    subId: '',
    initialInstruction: '',
    reviewJob: null,
  },
)

const emit = defineEmits<{
  close: []
  submitted: []
  applied: [payload: { mode: TaskNlMode; createdIds: string[]; taskId?: string }]
}>()

const data = useDataStore()
const session = useSessionStore()
const labels = useTaskLabelsStore()
const alarms = useTaskAlarms()
const taskNlQueue = useTaskNlQueueStore()
const composition = useInputComposition()

type Stage = 'input' | 'preview'
interface EditableSubtask extends TaskNlSubtaskDraft {
  createdId?: string
  checked: boolean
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
  alarmAt?: string | null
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
  alarmAt?: string | null
  setAlarm: boolean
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
const submitting = ref(false)
const submitError = ref('')
const applying = ref(false)
const applyError = ref('')
const dismissing = ref(false)

const updateState = ref<EditableUpdateState | null>(null)

let generation = 0

const identity = computed(() => `${session.account?.accountId ?? ''}:${session.userId}`)
const resolvedTaskId = computed(() => props.reviewJob?.taskId || props.taskId)
const resolvedSubId = computed(() => props.reviewJob?.subId || props.subId)
const isConflictReview = computed(
  () => props.mode === 'UPDATE' && props.reviewJob?.status === 'CONFLICT' && !!props.reviewJob.updateProposal,
)
const draftKey = computed(
  () => `wao-task-nl-draft:${identity.value}:${props.mode}:${resolvedTaskId.value}:${resolvedSubId.value}`,
)
const capabilityStorageKey = computed(() => `wao-task-nl-capability:${identity.value}`)

const openProjects = computed(() => data.projects.filter((project) => project.status !== '已完成'))
const targetTask = computed(() => (resolvedTaskId.value ? data.taskById(resolvedTaskId.value) : undefined))
const targetSub = computed(() =>
  resolvedTaskId.value && resolvedSubId.value
    ? data.subById(resolvedTaskId.value, resolvedSubId.value)
    : undefined,
)

const dialogTitle = computed(() => {
  if (stage.value === 'preview') {
    const num = targetTask.value?.number != null ? `#${targetTask.value.number} ` : ''
    const title = targetSub.value?.text || targetTask.value?.title || '当前任务'
    return `核对并发冲突 · ${num}${title}`
  }
  return props.mode === 'CREATE' ? 'AI 指令新建任务' : 'AI 指令更新任务'
})

const dialogDescription = computed(() => {
  if (stage.value === 'preview') {
    return '后台解析期间原任务已被修改；请核对以下勾选变更，确认后再写入任务'
  }
  return props.mode === 'CREATE'
    ? '描述你想做的事、时间或步骤，保存后将在后台自动解析并创建任务'
    : '可拆分子任务、设置提醒、调整排期或记录进展，保存后后台自动应用'
})

const contextBanner = computed(() => {
  if (props.mode === 'CREATE') {
    const dest = props.defaultProjectName || '收集箱'
    return `默认落入「${dest}」（若指令里提到具体清单会自动匹配；保存后不阻断当前操作）`
  }
  const num = targetSub.value?.number ?? targetTask.value?.number
  const prefix = num != null ? `#${num} ` : ''
  const title = targetSub.value?.text || targetTask.value?.title || '未命名任务'
  return `当前目标${resolvedSubId.value ? '子任务' : '任务'}：${prefix}${title}`
})

const examples = computed(() =>
  props.mode === 'CREATE'
    ? [
        '明天下午3点对齐需求，周五截止，优先级 P1，拆成整理文档和评审确认两个子任务',
        '本周内完成接口联调并通知测试；另外下周二上午预约体检',
      ]
    : [
        '结合任务描述和以上内容，按执行顺序拆成子任务，已有的不要重复创建',
        '明天上午 9 点提醒我跟进',
        '已完成，补充结论评论，把剩余子任务标为已完成',
      ],
)

const selectedCapability = computed(() =>
  capabilities.value.find((item) => item.id === selectedCapabilityId.value),
)
const hasAvailableCapability = computed(() =>
  capabilities.value.some((item) => item.id === selectedCapabilityId.value && item.available),
)

const updateConflictError = computed(() => {
  if (props.mode !== 'UPDATE' || !updateState.value || !targetTask.value) return ''
  if (data.taskConflicts[targetTask.value.id]) {
    return '该任务在另一窗口已有未决同步冲突，请先处理后再应用 AI 更新。'
  }
  return ''
})

const selectedUpdateChangeCount = computed(() => {
  const state = updateState.value
  if (!state) return 0
  let count = state.setAlarm ? 1 : 0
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

function resetAllState() {
  generation++
  stage.value = 'input'
  submitting.value = false
  submitError.value = ''
  applyError.value = ''
  applying.value = false
  dismissing.value = false
  updateState.value = null
}

function loadDraft() {
  if (props.reviewJob) {
    instruction.value = taskNlQueue.retryInstruction(props.reviewJob)
    return
  }
  if (props.initialInstruction) {
    instruction.value = props.initialInstruction
    return
  }
  try {
    instruction.value = localStorage.getItem(draftKey.value) ?? ''
  } catch {
    instruction.value = ''
  }
}

function saveDraft() {
  if (props.reviewJob) return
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

function syncReviewJobState() {
  if (isConflictReview.value && props.reviewJob?.updateProposal) {
    updateState.value = toEditableUpdateState(props.reviewJob.updateProposal)
    stage.value = 'preview'
    applyError.value = ''
  } else {
    updateState.value = null
    stage.value = 'input'
  }
}

watch(
  [draftKey, () => props.reviewJob?.id, () => props.initialInstruction],
  () => {
    resetAllState()
    loadDraft()
    syncReviewJobState()
    void loadCapabilities()
  },
  { immediate: true, flush: 'sync' },
)

watch(instruction, saveDraft)

onBeforeUnmount(() => {
  generation++
})

function handleTextareaKeydown(event: KeyboardEvent) {
  if (composition.guard(event)) return
  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && !submitting.value) {
    event.preventDefault()
    void submitCommand()
  }
}

function fillExample(text: string) {
  if (submitting.value) return
  if (instruction.value.includes(text)) return
  submitError.value = ''
  const next = [instruction.value.trimEnd(), text].filter(Boolean).join('\n')
  if (next.length > 4000) { submitError.value = '追加后超过 4000 字，请精简后重试'; return }
  instruction.value = next
}

function uidLike(prefix: string) {
  return `${prefix}${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`
}

function toEditableUpdateState(proposal: TaskNlUpdateProposal): EditableUpdateState {
  const hasProgress = !!proposal.progressNote?.text?.trim()
  return {
    taskId: proposal.taskId,
    alarmAt: proposal.alarmAt,
    setAlarm: !!proposal.alarmAt,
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

function submitCommand() {
  const text = instruction.value.trim()
  if (!text || submitting.value || !hasAvailableCapability.value) return
  const currentGen = generation
  submitting.value = true
  submitError.value = ''
  try {
    taskNlQueue.enqueue({
      requestId: newTaskNlRequestId(),
      mode: props.mode,
      instruction: text,
      taskId: props.mode === 'UPDATE' ? resolvedTaskId.value : null,
      subId: props.mode === 'UPDATE' && resolvedSubId.value ? resolvedSubId.value : null,
      defaultProjectId: props.mode === 'CREATE' ? props.defaultProjectId : '',
      aiCapabilityId: selectedCapabilityId.value,
      autoApply: true,
    })
    if (currentGen !== generation) return
    clearDraft()
    emit('submitted')
    emit('close')
  } catch (error) {
    if (currentGen !== generation) return
    submitError.value = error instanceof Error && error.message ? error.message : '提交失败，原文已保留，请重试'
  } finally {
    if (currentGen === generation && submitError.value) submitting.value = false
  }
}

async function dismissConflict() {
  if (!props.reviewJob || dismissing.value || applying.value) return
  const currentGen = generation
  dismissing.value = true
  applyError.value = ''
  try {
    await taskNlQueue.resolve(props.reviewJob.id, 'DISMISSED')
    if (currentGen !== generation) return
    emit('close')
  } catch (error) {
    if (currentGen !== generation) return
    applyError.value = error instanceof Error && error.message ? error.message : '操作失败，请重试'
  } finally {
    if (currentGen === generation) dismissing.value = false
  }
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

async function applyUpdate() {
  const state = updateState.value
  const task = targetTask.value
  if (!state || !task || applying.value || dismissing.value || updateConflictError.value) return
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
          if (createdSubId) subAdd.createdId = createdSubId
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
          if (createdSubId) subAdd.createdId = createdSubId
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

    const reminders = [
      { checked: state.setAlarm, subId: state.subId, alarmAt: state.alarmAt },
      ...state.subtaskUpdates,
      ...state.subtaskAdds.map(item => ({ ...item, subId: item.createdId })),
    ]
    for (const item of reminders) {
      if (!item.checked || !item.alarmAt || item.subId === undefined) continue
      if (!alarms) throw Error('本机闹钟尚未就绪')
      await alarms.scheduleFromTask(task.id, item.subId, item.alarmAt)
      if (currentGen !== generation) return
    }
    if (props.reviewJob) {
      await taskNlQueue.resolve(props.reviewJob.id, 'APPLIED')
      if (currentGen !== generation) return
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
  if (applying.value || submitting.value || dismissing.value) return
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
    :close-disabled="applying || submitting || dismissing"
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
              :disabled="submitting || capabilitiesLoading || !capabilities.length"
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
          label="描述要做的事，或直接粘贴清单"
          :hint="'Ctrl/⌘ + Enter 保存到本机，后台自动应用。可为每项设置一个本机闹钟（北京时间）。'"
        >
          <template #default="{ id, describedBy }">
            <textarea
              :id="id"
              v-model="instruction"
              :aria-describedby="describedBy"
              rows="5"
              maxlength="4000"
              :readonly="submitting"
              :placeholder="mode === 'CREATE'
                ? '例如：明天下午3点前完成登录态排查并给测试反馈，优先级 P1，拆成复现问题和补充回归用例两个子任务…'
                : '例如：分析任务描述，拆成开发、联调、验收三个子任务。周五截止，周四上午 9 点提醒我验收。'"
              @compositionstart="composition.start"
              @compositionend="composition.end"
              @keydown="handleTextareaKeydown"
            />
          </template>
        </WaoField>

        <div class="examples-row">
          <span class="examples-title">{{ instruction.trim() ? '追加指令' : '试试这样说' }}</span>
          <button
            v-for="sample in examples"
            :key="sample"
            type="button"
            class="example-chip"
            :disabled="submitting"
            @click="fillExample(sample)"
          >
            {{ sample }}
          </button>
        </div>

        <p v-if="submitError" class="banner banner-danger" role="alert">
          <i class="ri-error-warning-line" aria-hidden="true" />
          <span>{{ submitError }}</span>
        </p>
      </template>

      <template v-else-if="stage === 'preview' && mode === 'UPDATE' && updateState">
        <p v-if="updateConflictError" class="banner banner-danger" role="alert">
          <i class="ri-error-warning-line" aria-hidden="true" />
          <span>{{ updateConflictError }}</span>
        </p>

        <p v-else-if="isConflictReview" class="banner banner-warning" role="status">
          <i class="ri-alert-line" aria-hidden="true" />
          <span>AI 后台解析期间该任务已被修改；为避免覆盖最新内容，请核对以下变更后确认应用，或选择忽略此建议。</span>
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
            !updateState.alarmAt &&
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
          <label v-if="updateState.alarmAt" class="sub-change-row">
            <input v-model="updateState.setAlarm" type="checkbox" :disabled="applying" />
            本机闹钟 · {{ updateState.alarmAt.replace('T', ' ') }}（北京时间）
          </label>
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
                <template v-if="subUpd.alarmAt"> · 闹钟 {{ subUpd.alarmAt.replace('T', ' ') }}</template>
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
                <template v-if="subAdd.alarmAt"> · 闹钟 {{ subAdd.alarmAt.replace('T', ' ') }}</template>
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
        <WaoButton variant="secondary" :disabled="submitting" @click="handleClose">取消</WaoButton>
        <WaoButton
          variant="primary"
          :loading="submitting"
          :disabled="!instruction.trim() || !hasAvailableCapability || submitting"
          @click="submitCommand"
        >
          {{ submitting ? '提交中…' : '保存，后台处理' }}
        </WaoButton>
      </template>

      <template v-else-if="stage === 'preview' && mode === 'UPDATE'">
        <WaoButton
          v-if="isConflictReview"
          variant="ghost"
          :loading="dismissing"
          :disabled="applying || dismissing || hasAnyAppliedUpdateStep"
          @click="dismissConflict"
        >
          忽略此建议
        </WaoButton>
        <span class="footer-status" />
        <WaoButton variant="secondary" :disabled="applying || dismissing" @click="handleClose">取消</WaoButton>
        <WaoButton
          variant="primary"
          :loading="applying"
          :disabled="applying || dismissing || !!updateConflictError || selectedUpdateChangeCount === 0"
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
