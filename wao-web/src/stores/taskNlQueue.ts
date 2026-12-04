import { computed, ref, watch } from 'vue'
import { defineStore } from 'pinia'
import {
  fetchTaskNlJobs,
  resolveTaskNlJob,
  submitTaskNlJob,
  type TaskNlJobResult,
  type TaskNlJobStatus,
  type TaskNlResolveAction,
  type TaskNlSubmitPayload,
} from '@/api/taskNl'
import { toast } from '@/composables/toast'
import { useDataStore } from './data'
import { useSessionStore } from './session'
import { useTaskLabelsStore } from './taskLabels'

const POLL_INTERVAL_MS = 2500
const ACTIVE_STATUSES = new Set<TaskNlJobStatus>(['QUEUED', 'RUNNING'])
const TERMINAL_NOTIFY_STATUSES = new Set<TaskNlJobStatus>(['APPLIED', 'CONFLICT', 'FAILED'])

export function isTaskNlActiveStatus(status: TaskNlJobStatus): boolean {
  return ACTIVE_STATUSES.has(status)
}

/** 待办自然语言异步后台队列状态管理：按账号隔离，支持低频轮询、结果自动刷新与冲突恢复。 */
export const useTaskNlQueueStore = defineStore('task-nl-queue', () => {
  const session = useSessionStore()
  const data = useDataStore()
  const labels = useTaskLabelsStore()

  const jobs = ref<TaskNlJobResult[]>([])
  const loading = ref(false)
  const error = ref('')
  const instructionsById = ref<Record<string, string>>({})

  let epoch = 0
  let initialized = false
  let pollTimer: number | null = null
  let inFlightLoad: Promise<void> | null = null
  let seenTerminal = new Set<string>()
  let visibilityListenerAttached = false

  const identity = computed(() => `${session.account?.accountId ?? ''}:${session.userId}`)

  const activeCount = computed(() => jobs.value.filter((job) => isTaskNlActiveStatus(job.status)).length)
  const conflictCount = computed(() => jobs.value.filter((job) => job.status === 'CONFLICT').length)
  const failedCount = computed(() => jobs.value.filter((job) => job.status === 'FAILED').length)
  const attentionCount = computed(() => conflictCount.value + failedCount.value)

  function stopPolling() {
    if (pollTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(pollTimer)
    }
    pollTimer = null
  }

  function isDocumentHidden() {
    return typeof document !== 'undefined' && document.visibilityState === 'hidden'
  }

  function ensureVisibilityListener() {
    if (visibilityListenerAttached || typeof document === 'undefined') return
    visibilityListenerAttached = true
    document.addEventListener('visibilitychange', () => {
      if (!isDocumentHidden() && activeCount.value > 0 && session.authed) {
        void load()
      }
    })
  }

  function schedulePolling(generation: number) {
    stopPolling()
    if (generation !== epoch || !session.authed || activeCount.value <= 0) return
    if (isDocumentHidden() || typeof window === 'undefined') return
    ensureVisibilityListener()
    pollTimer = window.setTimeout(() => {
      pollTimer = null
      if (generation !== epoch) return
      void load()
    }, POLL_INTERVAL_MS)
  }

  function mergeJob(job: TaskNlJobResult) {
    const rest = jobs.value.filter((item) => item.id !== job.id)
    jobs.value = [job, ...rest].slice(0, 20)
  }

  async function refreshTasksAfterApply(generation: number) {
    if (generation !== epoch) return
    await Promise.allSettled([data.hydrate(['tasks']), labels.load()])
  }

  function notifyTransitions(nextJobs: TaskNlJobResult[], generation: number, allowToast: boolean) {
    let appliedAny = false
    for (const job of nextJobs) {
      if (!TERMINAL_NOTIFY_STATUSES.has(job.status)) continue
      const key = `${job.id}:${job.status}`
      if (seenTerminal.has(key)) continue
      seenTerminal.add(key)
      if (!allowToast) continue
      if (job.status === 'APPLIED') {
        appliedAny = true
        toast(job.summary || 'AI 已自动完成待办处理', 'ri-sparkling-2-line')
      } else if (job.status === 'CONFLICT') {
        toast(
          job.summary
            ? `检测到版本冲突，请核对：${job.summary}`
            : '任务在 AI 处理期间已被其他编辑修改，请在队列中核对应用',
          'ri-error-warning-line',
        )
      } else if (job.status === 'FAILED') {
        toast(job.error || 'AI 后台处理失败，可在队列中重试', 'ri-error-warning-line')
      }
    }
    if (appliedAny) {
      void refreshTasksAfterApply(generation)
    }
  }

  async function load(): Promise<void> {
    if (!session.authed) return
    if (inFlightLoad) return inFlightLoad
    const generation = epoch
    loading.value = true
    inFlightLoad = (async () => {
      try {
        const list = await fetchTaskNlJobs()
        if (generation !== epoch) return
        const allowToast = initialized
        jobs.value = list
        error.value = ''
        initialized = true
        notifyTransitions(list, generation, allowToast)
        schedulePolling(generation)
      } catch (err) {
        if (generation !== epoch) return
        error.value = err instanceof Error && err.message ? err.message : '读取 AI 队列状态失败'
        schedulePolling(generation)
      } finally {
        if (generation === epoch) loading.value = false
        inFlightLoad = null
      }
    })()
    return inFlightLoad
  }

  async function submitAsync(payload: TaskNlSubmitPayload): Promise<TaskNlJobResult> {
    const generation = epoch
    const submitted = await submitTaskNlJob({ ...payload, autoApply: payload.autoApply ?? true })
    if (generation !== epoch) throw new Error('账号已切换，请重新提交')
    instructionsById.value = {
      ...instructionsById.value,
      [submitted.id]: payload.instruction,
    }
    initialized = true
    mergeJob(submitted)
    if (submitted.status === 'APPLIED') {
      seenTerminal.add(`${submitted.id}:APPLIED`)
      await refreshTasksAfterApply(generation)
      toast(submitted.summary || 'AI 已自动完成待办处理', 'ri-sparkling-2-line')
    } else if (isTaskNlActiveStatus(submitted.status)) {
      schedulePolling(generation)
    } else {
      notifyTransitions([submitted], generation, true)
    }
    return submitted
  }

  async function resolve(id: string, action: TaskNlResolveAction): Promise<TaskNlJobResult> {
    const generation = epoch
    const updated = await resolveTaskNlJob(id, action)
    if (generation !== epoch) throw new Error('账号已切换')
    mergeJob(updated)
    seenTerminal.add(`${updated.id}:${updated.status}`)
    if (action === 'APPLIED') {
      await refreshTasksAfterApply(generation)
    }
    return updated
  }

  function retryInstruction(job: TaskNlJobResult): string {
    return instructionsById.value[job.id] ?? job.instructionPreview ?? ''
  }

  function reset() {
    epoch++
    initialized = false
    inFlightLoad = null
    stopPolling()
    jobs.value = []
    loading.value = false
    error.value = ''
    instructionsById.value = {}
    seenTerminal = new Set()
  }

  watch(identity, () => reset(), { flush: 'sync' })

  return {
    jobs,
    loading,
    error,
    activeCount,
    conflictCount,
    failedCount,
    attentionCount,
    load,
    submitAsync,
    resolve,
    retryInstruction,
    reset,
  }
})
