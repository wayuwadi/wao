import { mount, flushPromises } from '@vue/test-utils'
import { nextTick, reactive } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import TaskNlCommandDialog from '@/components/task/TaskNlCommandDialog.vue'
import type { TaskNlJobResult } from '@/api/taskNl'

const apiMock = vi.hoisted(() => ({
  fetchAiCapabilities: vi.fn(),
  waitForTaskNlJob: vi.fn(),
}))

vi.mock('@/api/assistant', () => ({
  fetchAiCapabilities: apiMock.fetchAiCapabilities,
}))

vi.mock('@/api/taskNl', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/api/taskNl')>()
  return {
    ...original,
    newTaskNlRequestId: () => 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    waitForTaskNlJob: apiMock.waitForTaskNlJob,
  }
})

let session: ReturnType<typeof reactive<{ account: { accountId: string }; userId: string }>>
let dataStore: ReturnType<typeof reactive<any>>
let labelsStore: ReturnType<typeof reactive<any>>

vi.mock('@/stores/session', () => ({
  useSessionStore: () => session,
}))
vi.mock('@/stores/data', () => ({
  useDataStore: () => dataStore,
}))
vi.mock('@/stores/taskLabels', () => ({
  useTaskLabelsStore: () => labelsStore,
}))

const stubs = {
  SettingsDialogShell: {
    template: '<div role="dialog"><slot /><footer><slot name="footer" /></footer></div>',
  },
}

const findButton = (wrapper: ReturnType<typeof mount>, text: string) =>
  wrapper.findAll('button').find((b) => b.text().includes(text))!

beforeEach(() => {
  localStorage.clear()
  vi.clearAllMocks()
  session = reactive({ account: { accountId: 'acc1' }, userId: 'me' })
  dataStore = reactive({
    projects: [{ id: 'p1', name: '产品迭代', status: '进行中' }],
    tasks: [
      {
        id: 't-exist',
        number: 12,
        title: '登录态排查',
        project: 'p1',
        status: '待办',
        pr: 'P2',
        owner: 'me',
        due: '2026-12-04',
        start: '',
        startAt: null,
        endAt: null,
        schedulePeriod: null,
        desc: '初始背景',
        subs: [{ id: 's1', text: '复现弱网', done: false }],
        editVersion: 'ev1',
      },
    ],
    taskConflicts: {} as Record<string, boolean>,
    taskSaveStates: {} as Record<string, string>,
    taskSaveErrors: {} as Record<string, string>,
    taskById: (id: string) => dataStore.tasks.find((t: any) => t.id === id),
    subById: (taskId: string, subId: string) =>
      dataStore.taskById(taskId)?.subs?.find((s: any) => s.id === subId),
    taskSaveState: (id: string) => dataStore.taskSaveStates[id] ?? 'saved',
    taskSaveError: (id: string) => dataStore.taskSaveErrors[id] ?? '',
    addTask: vi.fn(async (payload: any, id: string) => {
      dataStore.tasks.push({ id, ...payload, editVersion: 'ev-new' })
      dataStore.taskSaveStates[id] = 'saved'
      return { task: { id }, persisted: true }
    }),
    patchTask: vi.fn((id: string, patch: any) => {
      const task = dataStore.taskById(id)
      if (task) Object.assign(task, patch)
    }),
    addSub: vi.fn((_taskId: string, text: string) => `s-new-${text}`),
    updateSub: vi.fn(),
    setSubState: vi.fn(),
    flushTask: vi.fn(async () => {}),
    addTaskComment: vi.fn(async () => true),
  })
  labelsStore = reactive({
    ready: true,
    load: vi.fn(async () => {
      labelsStore.ready = true
    }),
    get: vi.fn((taskId: string, subId = '') => ({
      taskId,
      subId,
      revision: 1,
      tags: ['旧标签'],
    })),
    save: vi.fn(async (val: any) => val),
  })
  apiMock.fetchAiCapabilities.mockResolvedValue([
    {
      id: 'local-codex',
      label: '本机 Codex',
      provider: 'codex',
      executionMode: 'LOCAL_CODEX',
      available: true,
      message: '已就绪',
    },
  ])
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('TaskNlCommandDialog', () => {
  it('CREATE 模式支持多任务与子任务预览、部分失败锁定已创建项并幂等重试', async () => {
    const createJob: TaskNlJobResult = {
      id: 'tnl1',
      status: 'SUCCEEDED',
      mode: 'CREATE',
      capabilityId: 'local-codex',
      capabilityLabel: '本机 Codex',
      error: null,
      updateProposal: null,
      createProposal: {
        summary: '识别到 2 条任务',
        warnings: [],
        tasks: [
          {
            title: '完成接口联调',
            project: 'p1',
            projectName: '产品迭代',
            pr: 'P1',
            status: '待办',
            due: '2026-12-05',
            start: '2026-12-04',
            startAt: '2026-12-04T15:00',
            endAt: '2026-12-04T16:00',
            schedulePeriod: null,
            desc: '联调说明',
            tags: ['联调'],
            subtasks: [{ title: '回归接口', pr: 'P1', due: '', done: false }],
          },
          {
            title: '预约体检',
            project: '',
            projectName: '收集箱',
            pr: 'P2',
            status: '待办',
            due: '',
            start: '2026-12-08',
            startAt: '',
            endAt: '',
            schedulePeriod: 'MORNING',
            desc: '',
            tags: [],
            subtasks: [],
          },
        ],
      },
    }
    apiMock.waitForTaskNlJob.mockResolvedValue(createJob)

    const wrapper = mount(TaskNlCommandDialog, {
      props: { mode: 'CREATE', defaultProjectId: 'p1', defaultProjectName: '产品迭代' },
      global: { stubs },
    })
    await flushPromises()

    await wrapper.get('textarea').setValue('明天下午3点联调，另外下周二上午预约体检')
    await findButton(wrapper, 'AI 解析').trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('识别到 2 条任务')
    expect(wrapper.findAll('.create-card')).toHaveLength(2)

    dataStore.addTask
      .mockResolvedValueOnce({ task: { id: 't1' }, persisted: true })
      .mockResolvedValueOnce({ task: { id: 't2' }, persisted: false })

    await findButton(wrapper, '确认创建（2 项）').trigger('click')
    await flushPromises()

    expect(dataStore.addTask).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).toContain('已创建')
    expect(wrapper.text()).toContain('重试未创建项（1 项）')

    dataStore.addTask.mockResolvedValueOnce({ task: { id: 't2' }, persisted: true })
    await findButton(wrapper, '重试未创建项（1 项）').trigger('click')
    await flushPromises()

    // 第 1 条已锁定，重试时只调用第 2 条
    expect(dataStore.addTask).toHaveBeenCalledTimes(3)
    expect(labelsStore.save).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('applied')?.[0]?.[0]).toMatchObject({ mode: 'CREATE' })
    wrapper.unmount()
  })

  it('UPDATE 模式默认发评论，分步失败重试不重复修改字段，并拦截图版本冲突', async () => {
    const updateJob: TaskNlJobResult = {
      id: 'tnl2',
      status: 'SUCCEEDED',
      mode: 'UPDATE',
      capabilityId: 'local-codex',
      capabilityLabel: '本机 Codex',
      error: null,
      createProposal: null,
      updateProposal: {
        taskId: 't-exist',
        subId: null,
        baseEditVersion: 'ev1',
        summary: '延后截止并记录进展',
        warnings: [],
        fieldChanges: [
          { field: 'status', label: '状态', beforeValue: '待办', afterValue: '进行中', clear: false },
          { field: 'due', label: '截止日期', beforeValue: '2026-12-04', afterValue: '2026-12-11', clear: false },
        ],
        descriptionChange: { mode: 'NONE', text: '' },
        progressNote: { text: '已定位并发刷新根因', defaultTarget: 'COMMENT' },
        subtaskAdds: [{ title: '补充单测', pr: 'P1', due: '', done: false }],
        subtaskUpdates: [{ subId: 's1', currentTitle: '复现弱网', title: null, state: '已完成', due: null, pr: null }],
        tagsToAdd: ['根因明确'],
        tagsToRemove: ['旧标签'],
      },
    }
    apiMock.waitForTaskNlJob.mockResolvedValue(updateJob)

    const wrapper = mount(TaskNlCommandDialog, {
      props: { mode: 'UPDATE', taskId: 't-exist' },
      global: { stubs },
    })
    await flushPromises()

    await wrapper.get('textarea').setValue('状态改进行中，延期到11号，记一条已定位根因进展')
    await findButton(wrapper, 'AI 解析').trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('延后截止并记录进展')
    expect((wrapper.find('input[value="COMMENT"]').element as HTMLInputElement).checked).toBe(true)

    // 验证可切换为追加描述再切回评论
    await wrapper.find('input[value="DESC_APPEND"]').setValue(true)
    await wrapper.find('input[value="COMMENT"]').setValue(true)

    // 模拟评论发送失败一次，验证重试不重复 patchTask / addSub / saveLabels
    dataStore.addTaskComment.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    await findButton(wrapper, '确认应用').trigger('click')
    await flushPromises()

    expect(dataStore.patchTask).toHaveBeenCalledTimes(1)
    expect(labelsStore.save).toHaveBeenCalledWith({
      taskId: 't-exist',
      subId: '',
      revision: 1,
      tags: ['根因明确'],
    })
    expect(wrapper.text()).toContain('任务评论发送失败')

    await findButton(wrapper, '重试未完成步骤').trigger('click')
    await flushPromises()

    expect(dataStore.patchTask).toHaveBeenCalledTimes(1)
    expect(labelsStore.save).toHaveBeenCalledTimes(1)
    expect(dataStore.addTaskComment).toHaveBeenCalledTimes(2)
    expect(wrapper.emitted('applied')?.[0]?.[0]).toEqual({
      mode: 'UPDATE',
      createdIds: [],
      taskId: 't-exist',
    })
    wrapper.unmount()
  })

  it('版本变化冲突阻止直接应用，切换账号中止进行中解析并隔离草稿', async () => {
    let capturedSignal: AbortSignal | undefined
    apiMock.waitForTaskNlJob.mockImplementation((_payload: any, opts: any) => {
      capturedSignal = opts.signal
      return new Promise(() => {})
    })

    const wrapper = mount(TaskNlCommandDialog, {
      props: { mode: 'UPDATE', taskId: 't-exist' },
      global: { stubs },
    })
    await flushPromises()

    const textarea = wrapper.get('textarea')
    await textarea.setValue('延后到下周')
    // 中文输入法组合期间 Ctrl+Enter 不提交
    await textarea.trigger('compositionstart')
    await textarea.trigger('keydown', { key: 'Enter', ctrlKey: true })
    expect(apiMock.waitForTaskNlJob).not.toHaveBeenCalled()
    await textarea.trigger('compositionend')
    await textarea.trigger('keydown', { key: 'Enter', ctrlKey: true })
    await flushPromises()

    expect(apiMock.waitForTaskNlJob).toHaveBeenCalledTimes(1)
    expect(capturedSignal?.aborted).toBe(false)

    // 切换账号立即中止请求并恢复空草稿
    session.userId = 'other'
    await nextTick()
    await flushPromises()
    expect(capturedSignal?.aborted).toBe(true)
    expect((wrapper.get('textarea').element as HTMLTextAreaElement).value).toBe('')
    expect(localStorage.getItem('wao-task-nl-draft:acc1:me:UPDATE:t-exist:')).toBe('延后到下周')
    wrapper.unmount()
  })
})
