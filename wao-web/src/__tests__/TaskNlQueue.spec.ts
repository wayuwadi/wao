import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick, reactive } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useTaskNlQueueStore } from '@/stores/taskNlQueue'
import TaskNlQueueMenu from '@/components/task/TaskNlQueueMenu.vue'
import type { TaskNlJobResult } from '@/api/taskNl'

const apiMock = vi.hoisted(() => ({
  fetchTaskNlJobs: vi.fn(),
  submitTaskNlJob: vi.fn(),
  resolveTaskNlJob: vi.fn(),
}))

const toastMock = vi.hoisted(() => vi.fn())

vi.mock('@/api/taskNl', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/api/taskNl')>()
  return {
    ...original,
    fetchTaskNlJobs: apiMock.fetchTaskNlJobs,
    submitTaskNlJob: apiMock.submitTaskNlJob,
    resolveTaskNlJob: apiMock.resolveTaskNlJob,
  }
})

vi.mock('@/composables/toast', () => ({
  toast: toastMock,
}))

let session: ReturnType<typeof reactive<{ account: { accountId: string }; userId: string; authed: boolean }>>
let dataStore: ReturnType<typeof reactive<any>>
let labelsStore: ReturnType<typeof reactive<any>>
let uiStore: ReturnType<typeof reactive<any>>

vi.mock('@/stores/session', () => ({
  useSessionStore: () => session,
}))
vi.mock('@/stores/data', () => ({
  useDataStore: () => dataStore,
}))
vi.mock('@/stores/taskLabels', () => ({
  useTaskLabelsStore: () => labelsStore,
}))
vi.mock('@/stores/ui', () => ({
  useUiStore: () => uiStore,
}))

function makeJob(overrides: Partial<TaskNlJobResult>): TaskNlJobResult {
  return {
    id: 'tnl1',
    status: 'QUEUED',
    mode: 'CREATE',
    taskId: null,
    subId: null,
    instructionPreview: '明天整理周报',
    capabilityId: 'local-codex',
    capabilityLabel: '本机 Codex',
    summary: null,
    error: null,
    createdAt: '2026-12-04T07:00:00Z',
    finishedAt: null,
    appliedResult: null,
    createProposal: null,
    updateProposal: null,
    ...overrides,
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  setActivePinia(createPinia())
  session = reactive({ account: { accountId: 'acc1' }, userId: 'me', authed: true })
  dataStore = reactive({ hydrate: vi.fn(async () => {}) })
  labelsStore = reactive({ load: vi.fn(async () => {}) })
  uiStore = reactive({ openTask: vi.fn() })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('useTaskNlQueueStore & TaskNlQueueMenu', () => {
  it('后台入队后轮询至 APPLIED，自动刷新任务与标签并弹出完成提示', async () => {
    const queued = makeJob({ id: 'tnl1', status: 'QUEUED' })
    const applied = makeJob({
      id: 'tnl1',
      status: 'APPLIED',
      summary: '已创建 1 条任务：明天整理周报',
      appliedResult: {
        createdTasks: [{ id: 't-new-1', title: '明天整理周报' }],
        updatedTaskId: null,
        updatedTaskTitle: null,
        appliedChanges: ['已创建任务「明天整理周报」'],
        warnings: [],
      },
    })
    apiMock.submitTaskNlJob.mockResolvedValue(queued)
    apiMock.fetchTaskNlJobs.mockResolvedValue([applied])

    const queue = useTaskNlQueueStore()
    await queue.submitAsync({
      requestId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      mode: 'CREATE',
      instruction: '明天下午3点整理周报（详细内容）',
    })

    expect(queue.activeCount).toBe(1)
    expect(queue.retryInstruction(queued)).toBe('明天下午3点整理周报（详细内容）')

    await vi.advanceTimersByTimeAsync(2500)
    await flushPromises()

    expect(queue.activeCount).toBe(0)
    expect(queue.jobs[0]?.status).toBe('APPLIED')
    expect(dataStore.hydrate).toHaveBeenCalledWith(['tasks'])
    expect(labelsStore.load).toHaveBeenCalled()
    expect(toastMock).toHaveBeenCalledWith('已创建 1 条任务：明天整理周报', 'ri-sparkling-2-line')

    // 切换账号后清空队列与指令缓存，防止串号
    session.userId = 'other'
    await nextTick()
    expect(queue.jobs).toEqual([])
    expect(queue.retryInstruction(queued)).toBe('明天整理周报')
  })

  it('首次加载历史记录不重复弹窗，且队列菜单支持跳转任务、冲突核对与失败重试', async () => {
    const conflictJob = makeJob({
      id: 'tnl-conflict',
      mode: 'UPDATE',
      status: 'CONFLICT',
      taskId: 't1',
      summary: '延后到周五',
    })
    const failedJob = makeJob({
      id: 'tnl-failed',
      mode: 'CREATE',
      status: 'FAILED',
      instructionPreview: '买咖啡',
      error: '模型服务超时',
    })
    const appliedJob = makeJob({
      id: 'tnl-applied',
      status: 'APPLIED',
      appliedResult: {
        createdTasks: [{ id: 't-done', title: '复盘纪要' }],
        updatedTaskId: null,
        updatedTaskTitle: null,
        appliedChanges: [],
        warnings: [],
      },
    })
    apiMock.fetchTaskNlJobs.mockResolvedValue([conflictJob, failedJob, appliedJob])

    const wrapper = mount(TaskNlQueueMenu, {
      global: {
        stubs: {
          CellMenu: {
            template: '<div class="cell-menu-stub"><slot /></div>',
          },
        },
      },
    })
    await flushPromises()

    expect(toastMock).not.toHaveBeenCalled()
    expect(wrapper.find('.nl-queue-trigger').exists()).toBe(false)
    expect(wrapper.find('.nl-queue-panel').exists()).toBe(false)
    const anchor = document.createElement('button')

    wrapper.vm.openAt(anchor)
    await flushPromises()

    expect(wrapper.text()).toContain('延后到周五')
    expect(wrapper.text()).toContain('模型服务超时')

    await wrapper.get('.nl-task-link').trigger('click')
    expect(uiStore.openTask).toHaveBeenCalledWith('t-done')

    wrapper.vm.openAt(anchor)
    await flushPromises()
    const conflictBtn = wrapper.findAll('button').find((b) => b.text() === '核对并应用')!
    await conflictBtn.trigger('click')
    expect(wrapper.emitted('resolve-conflict')?.[0]?.[0]).toEqual(conflictJob)

    wrapper.vm.openAt(anchor)
    await flushPromises()
    const retryBtn = wrapper.findAll('button').find((b) => b.text() === '重新提交')!
    await retryBtn.trigger('click')
    expect(wrapper.emitted('retry')?.[0]?.[0]).toEqual(failedJob)
    wrapper.unmount()
  })
})

const command = { requestId: 'b'.repeat(32), mode: 'UPDATE' as const, taskId: 't1', instruction: '整理步骤，明早九点提醒我' }
const commandId = 'tnl' + command.requestId
const key = 'wao-task-nl-outbox:acc1:me:' + commandId

it('网络无回执也能立即保存，失败恢复后重试沿用原请求编号', async () => {
  localStorage.clear()
  let reject!: (reason: Error) => void
  apiMock.submitTaskNlJob.mockReturnValueOnce(new Promise((_, fail) => { reject = fail }))
  const queue = useTaskNlQueueStore()
  expect(queue.enqueue(command)).toBeUndefined()
  expect(JSON.parse(localStorage.getItem(key)!).payload).toEqual(command)
  expect(queue.pending).toHaveLength(1)
  reject(Error('网络超时'))
  await flushPromises()
  expect(queue.pending[0]?.[1].error).toBe('网络超时')
  session.userId = 'other'
  await nextTick()
  expect(queue.pending).toEqual([])
  apiMock.fetchTaskNlJobs.mockResolvedValue([])
  session.userId = 'me'
  await flushPromises()
  expect(queue.pending[0]?.[1].payload.instruction).toBe(command.instruction)
  apiMock.submitTaskNlJob.mockResolvedValueOnce(makeJob({ id: commandId, status: 'APPLIED' }))
  queue.retryLocal(commandId)
  queue.retryLocal(commandId)
  await flushPromises()
  expect(apiMock.submitTaskNlJob).toHaveBeenCalledTimes(2)
  expect(apiMock.submitTaskNlJob).toHaveBeenLastCalledWith({ ...command, autoApply: true })
  expect(localStorage.getItem(key)).toBeNull()
})

it('重启后只给本机发起的任务设置闹钟，刷新不重复设置', async () => {
  localStorage.setItem(key, JSON.stringify({ payload: command, accepted: true, error: '' }))
  const job = makeJob({ id: commandId, status: 'APPLIED', appliedResult: {
    createdTasks: [], updatedTaskId: 't1', updatedTaskTitle: '测试', warnings: [], appliedChanges: [],
    alarms: [{ taskId: 't1', subId: 's2', alarmAt: '2031-03-02T10:15' }],
  } })
  apiMock.fetchTaskNlJobs.mockResolvedValue([job, { ...job, id: 'other' }])
  const queue = useTaskNlQueueStore()
  const schedule = vi.fn().mockResolvedValue(undefined)
  queue.connectAlarms(schedule)
  await flushPromises()
  await queue.load()
  expect(schedule).toHaveBeenCalledTimes(1)
  expect(schedule).toHaveBeenCalledWith('t1', 's2', '2031-03-02T10:15')
  expect(localStorage.getItem(key)).toBeNull()
  expect(apiMock.submitTaskNlJob).not.toHaveBeenCalled()
})
