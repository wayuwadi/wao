import { computed, ref, watch } from 'vue'
import { defineStore } from 'pinia'
import {
  fetchTaskNlJobs,
  fetchTaskNlJob,
  resolveTaskNlJob,
  submitTaskNlJob,
  type TaskNlJobResult,
  type TaskNlJobStatus,
  type TaskNlResolveAction,
  type TaskNlSubmitPayload,
} from '@/api/taskNl'
import { toast } from '@/composables/toast'
import { taskNlOutbox } from './taskNlOutbox'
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

  const outbox = taskNlOutbox(identity)
  const waitingForResult = computed(() => Object.values(outbox.entries.value).some(item => item.accepted && !item.error))
  const pending = computed(() => Object.entries(outbox.entries.value).filter(([, item]) => !item.accepted || item.error))
  const settling = new Set<string>()
  type ScheduleAlarm = (task: string, sub: string | null, at: string) => Promise<void>
  let scheduleAlarm: ScheduleAlarm | undefined
  let revision = 0

  function connectAlarms(handler: ScheduleAlarm) {
    scheduleAlarm = handler
    resume()
    return () => { if (scheduleAlarm === handler) scheduleAlarm = undefined }
  }

  function resume() {
    if (!session.authed || !session.account?.accountId || !session.userId) return
    try { outbox.restore() } catch { return }
    if (Object.keys(outbox.entries.value).length) void load()
  }

  function failLocal(id: string, message: string) {
    const item = outbox.entries.value[id]
    if (!item) return
    item.error = message
    try { outbox.save(item) } catch { /* 已保存的原文仍可恢复 */ }
    toast(message + '，请右键待办目录，选择「处理失败与冲突」', 'ri-error-warning-line')
  }

  function forget(id: string) {
    try { outbox.remove(id) } catch { error.value = '本机记录未能清除' }
  }

  async function reconcile(job: TaskNlJobResult, generation: number) {
    const item = outbox.entries.value[job.id]
    if (!item || settling.has(job.id) || generation !== epoch) return
    instructionsById.value[job.id] = item.payload.instruction
    if (!item.accepted) {
      item.accepted = true
      item.error = ''
      try { outbox.save(item) } catch { /* 恢复时可通过任务编号再次核对 */ }
    }
    if (isTaskNlActiveStatus(job.status) || item.error) return
    const alarms = job.appliedResult?.alarms
    if (job.status !== 'APPLIED' || !alarms?.length) {
      if (job.status === 'APPLIED' && !initialized) void refreshTasksAfterApply(generation)
      forget(job.id)
      return
    }
    settling.add(job.id)
    try {
      await refreshTasksAfterApply(generation)
      const failures: string[] = []
      for (const alarm of alarms) {
        if (generation !== epoch) return
        if (!scheduleAlarm) throw Error('本机闹钟尚未就绪')
        try { await scheduleAlarm(alarm.taskId, alarm.subId, alarm.alarmAt) }
        catch (e) { failures.push(e instanceof Error ? e.message : '设置失败') }
      }
      if (generation !== epoch) return
      if (failures.length) throw Error(`${failures.length} 项失败，${failures[0]}`)
      forget(job.id)
      toast(`已设置 ${alarms.length} 个本机闹钟`, 'ri-alarm-line')
    } catch (e) {
      if (generation === epoch) failLocal(job.id, '任务已生效，闹钟未全部设置：' + (e instanceof Error ? e.message : '请重试'))
    } finally { if (generation === epoch) settling.delete(job.id) }
  }

  async function send(id: string) {
    const item = outbox.entries.value[id]
    if (!item || item.accepted) return
    const generation = epoch
    try {
      await submitAsync(item.payload)
    } catch (e) {
      if (generation === epoch && !item.accepted) failLocal(id, e instanceof Error ? e.message : '提交未确认')
    }
  }

  function enqueue(payload: TaskNlSubmitPayload) {
    if (!session.authed || !session.account?.accountId || !session.userId) throw Error('请先登录')
    if (payload.instruction.length > 4000) throw Error('指令最多 4000 字，请分段提交')
    let id: string
    try { id = outbox.save({ payload, error: '', accepted: false }) }
    catch { throw Error('本机保存失败，请保留原文并检查存储空间后重试') }
    void send(id)
  }

  function retryLocal(id: string) {
    const item = outbox.entries.value[id]
    if (!item?.error) return
    item.error = ''
    if (!item.accepted) void send(id)
    else void load()
  }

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
      if (!isDocumentHidden() && (activeCount.value > 0 || waitingForResult.value) && session.authed) {
        void load()
      }
    })
  }

  function schedulePolling(generation: number) {
    stopPolling()
    if (generation !== epoch || !session.authed || (!waitingForResult.value && activeCount.value <= 0)) return
    if (typeof window === 'undefined') return
    ensureVisibilityListener()
    // 切到其他应用时，仍需接收本机发起的闹钟配置。
    if (isDocumentHidden() && !waitingForResult.value) return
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
        if (!settling.has(job.id)) appliedAny = true
        toast(job.summary || 'AI 已自动完成待办处理', 'ri-sparkling-2-line')
      } else if (job.status === 'CONFLICT') {
        toast(
          job.summary
            ? `检测到版本冲突，请核对：${job.summary}`
            : '任务在 AI 处理期间已被其他编辑修改，请右键待办目录，选择「处理失败与冲突」',
          'ri-error-warning-line',
        )
      } else if (job.status === 'FAILED') {
        toast(job.error || 'AI 后台处理失败，请右键待办目录，选择「处理失败与冲突」', 'ri-error-warning-line')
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
    const started = revision
    loading.value = true
    inFlightLoad = (async () => {
      try {
        const list = [...await fetchTaskNlJobs()]
        if (generation !== epoch) return
        if (revision !== started) { schedulePolling(generation); return }
        // 最近记录有条数限制，仍在本机等待回执的任务需要单独核对。
        const missing = Object.entries(outbox.entries.value)
          .filter(([id, item]) => item.accepted && !item.error && !list.some(job => job.id === id))
        for (const [id] of missing) {
          if (generation !== epoch) return
          try { list.unshift(await fetchTaskNlJob(id)) }
          catch { if (generation === epoch) failLocal(id, '读取处理结果失败') }
        }
        if (generation !== epoch) return
        if (revision !== started) { schedulePolling(generation); return }
        const allowToast = initialized
        for (const job of list) void reconcile(job, generation)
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
        if (generation === epoch) { loading.value = false; inFlightLoad = null }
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
    revision++
    mergeJob(submitted)
    void reconcile(submitted, generation)
    if (submitted.status === 'APPLIED') {
      seenTerminal.add(`${submitted.id}:APPLIED`)
      if (!settling.has(submitted.id)) void refreshTasksAfterApply(generation)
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
    outbox.entries.value = {}
    settling.clear()
    initialized = false
    inFlightLoad = null
    stopPolling()
    jobs.value = []
    loading.value = false
    error.value = ''
    instructionsById.value = {}
    seenTerminal = new Set()
  }

  watch([identity, () => session.authed], reset, { flush: 'sync' })
  watch([identity, () => session.authed], resume)

  return {
    jobs,
    pending,
    enqueue,
    connectAlarms,
    retryLocal,
    forget,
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
