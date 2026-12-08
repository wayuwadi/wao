import { http, type ApiResponse } from './http'
import type { Priority, TaskStatus } from '@/types'

export type TaskNlMode = 'CREATE' | 'UPDATE'
export type TaskNlJobStatus =
  | 'QUEUED'
  | 'RUNNING'
  | 'APPLIED'
  | 'CONFLICT'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'DISMISSED'
export type TaskNlResolveAction = 'APPLIED' | 'DISMISSED'

export interface TaskNlSubtaskDraft {
  alarmAt?: string | null
  title: string
  pr: Priority
  due: string
  done: boolean
}

export interface TaskNlCreateDraft {
  alarmAt?: string | null
  title: string
  project: string
  projectName: string
  pr: Priority
  status: TaskStatus
  due: string
  start: string
  startAt: string
  endAt: string
  schedulePeriod: 'MORNING' | 'AFTERNOON' | 'EVENING' | null
  desc: string
  tags: string[]
  subtasks: TaskNlSubtaskDraft[]
}

export interface TaskNlCreateProposal {
  summary: string
  warnings: string[]
  tasks: TaskNlCreateDraft[]
}

export type TaskNlFieldKey =
  | 'title'
  | 'status'
  | 'pr'
  | 'due'
  | 'start'
  | 'startAt'
  | 'endAt'
  | 'schedulePeriod'
  | 'waiting'
  | 'project'

export interface TaskNlFieldChange {
  field: TaskNlFieldKey
  label: string
  beforeValue: string
  afterValue: string
  clear: boolean
}

export interface TaskNlDescriptionChange {
  mode: 'NONE' | 'APPEND' | 'REPLACE'
  text: string
}

export interface TaskNlProgressNote {
  text: string
  defaultTarget: 'COMMENT' | 'DESC_APPEND'
}

export interface TaskNlSubtaskUpdate {
  alarmAt?: string | null
  subId: string
  currentTitle: string
  title: string | null
  state: '未开始' | '进行中' | '待验证' | '已完成' | null
  due: string | null
  pr: Priority | null
}

export interface TaskNlUpdateProposal {
  alarmAt?: string | null
  taskId: string
  subId: string | null
  baseEditVersion: string | null
  summary: string
  warnings: string[]
  fieldChanges: TaskNlFieldChange[]
  descriptionChange: TaskNlDescriptionChange
  progressNote: TaskNlProgressNote | null
  subtaskAdds: TaskNlSubtaskDraft[]
  subtaskUpdates: TaskNlSubtaskUpdate[]
  tagsToAdd: string[]
  tagsToRemove: string[]
}

export interface TaskNlAppliedTaskRef {
  id: string
  title: string
}

export interface TaskNlAlarm {
  taskId: string
  subId: string | null
  alarmAt: string
}

export interface TaskNlAppliedResult {
  alarms?: TaskNlAlarm[] | null
  createdTasks: TaskNlAppliedTaskRef[]
  updatedTaskId: string | null
  updatedTaskTitle: string | null
  appliedChanges: string[]
  warnings: string[]
}

export interface TaskNlJobResult {
  id: string
  status: TaskNlJobStatus
  mode: TaskNlMode
  taskId: string | null
  subId: string | null
  instructionPreview: string
  capabilityId: string
  capabilityLabel: string
  summary: string | null
  error: string | null
  createdAt: string
  finishedAt: string | null
  appliedResult: TaskNlAppliedResult | null
  createProposal: TaskNlCreateProposal | null
  updateProposal: TaskNlUpdateProposal | null
}

export interface TaskNlSubmitPayload {
  requestId: string
  mode: TaskNlMode
  instruction: string
  taskId?: string | null
  subId?: string | null
  defaultProjectId?: string
  aiCapabilityId?: string
  autoApply?: boolean
}

export const newTaskNlRequestId = () => crypto.randomUUID().replace(/-/g, '')

async function readData<T>(request: Promise<{ data: ApiResponse<T> }>): Promise<T> {
  return (await request).data.data
}

export const fetchTaskNlJobs = () =>
  readData<TaskNlJobResult[]>(http.get('/api/task-nl/jobs'))

export const submitTaskNlJob = (payload: TaskNlSubmitPayload) =>
  readData<TaskNlJobResult>(http.post('/api/task-nl/jobs', payload))

export const fetchTaskNlJob = (id: string) =>
  readData<TaskNlJobResult>(http.get(`/api/task-nl/jobs/${encodeURIComponent(id)}`))

export const resolveTaskNlJob = (id: string, action: TaskNlResolveAction) =>
  readData<TaskNlJobResult>(http.post(`/api/task-nl/jobs/${encodeURIComponent(id)}/resolve`, { action }))

export interface WaitTaskNlOptions {
  signal?: AbortSignal
  onStatus?: (job: TaskNlJobResult) => void
  timeoutMs?: number
}

function createAbortError() {
  const err = new Error('已取消解析')
  err.name = 'AbortError'
  return err
}

function sleepWithAbort(ms: number, signal?: AbortSignal) {
  if (signal?.aborted) return Promise.reject(createAbortError())
  return new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      window.clearTimeout(timer)
      reject(createAbortError())
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** 提交自然语言解析并轮询到终态；响应 AbortSignal，防止切换账号或关闭弹窗后回写旧结果。 */
export async function waitForTaskNlJob(
  payload: TaskNlSubmitPayload,
  options: WaitTaskNlOptions = {},
): Promise<TaskNlJobResult> {
  if (options.signal?.aborted) throw createAbortError()
  let job = await submitTaskNlJob(payload)
  options.onStatus?.(job)
  const startedAt = Date.now()
  const timeoutMs = options.timeoutMs ?? 180_000
  let round = 0
  while (job.status === 'QUEUED' || job.status === 'RUNNING') {
    if (options.signal?.aborted) throw createAbortError()
    if (Date.now() - startedAt >= timeoutMs) {
      throw new Error('AI 解析等待超时，原文已保留，请重试或换更简短的描述')
    }
    round++
    await sleepWithAbort(round <= 5 ? 800 : 1500, options.signal)
    if (options.signal?.aborted) throw createAbortError()
    job = await fetchTaskNlJob(job.id)
    options.onStatus?.(job)
  }
  if (job.status === 'FAILED') {
    throw new Error(job.error || 'AI 解析失败，原文已保留，请重试')
  }
  return job
}
