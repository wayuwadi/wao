import { apiCreateProject, apiCreateVaultGroup } from '@/api/board'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import NewTaskModal from '@/components/overlays/NewTaskModal.vue'
// This suite verifies persistence, not the editor. Stop its lazy import at the
// module boundary so slower CI workers cannot finish loading after teardown.
vi.mock('@/components/ui/MarkdownEditor.vue', () => ({ default: { name: 'MarkdownEditor', props: ['modelValue', 'readonly'], template: '<div />' } }))
import ProjectDetailView from '@/views/ProjectDetailView.vue'
import { apiPutTask } from '@/api/board'
import { useToastHost } from '@/composables/toast'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { seedDataStore } from './helpers/seedDataStore'
import type { Task } from '@/types'
import { usePreferenceStore } from '@/stores/preferences'
import { useUiStore } from '@/stores/ui'
import { todayIso } from '@/utils/time'

vi.mock('@/api/board', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/api/board')>(),
  apiPutTask: vi.fn<typeof apiPutTask>(),
  apiCreateProject: vi.fn(),
  apiCreateVaultGroup: vi.fn(),
}))

vi.mock('@/api/ai', () => ({
  createAiRuns: vi.fn<() => Promise<unknown[]>>().mockResolvedValue([]),
  fetchTaskAiRuns: vi.fn<() => Promise<unknown[]>>().mockResolvedValue([]),
}))


const putTask = vi.mocked(apiPutTask)

function savedTask(id: string, task: Task): Promise<Task> {
  return Promise.resolve({ ...task, id })
}

describe('新建任务的落库反馈', () => {
  let data: ReturnType<typeof useDataStore>

  beforeEach(() => {
    // 隔离各用例中 store 的延迟保存，避免旧任务写入下一条用例的 API mock。
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    localStorage.clear()
    useToastHost().items.splice(0)
    setActivePinia(createPinia())
    data = useDataStore()
    seedDataStore(data)
    usePreferenceStore().defaultProject = data.projects[0]!.id
    data.apiLive = true
    putTask.mockReset()
  })

  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
  })

  it('在线创建项目失败不会生成伪造的本地成功记录', async () => {
    const count = data.projects.length
    vi.mocked(apiCreateProject).mockRejectedValueOnce(new Error('网络中断'))
    await expect(data.addProject({ name: '保留草稿', area: 'career', goal: '', visAll: false })).rejects.toThrow('网络中断')
    expect(data.projects).toHaveLength(count)
    const groups = data.vault.length
    vi.mocked(apiCreateVaultGroup).mockRejectedValueOnce(new Error('网络中断'))
    await expect(data.addVaultGroup('保留分组')).rejects.toThrow('网络中断')
    expect(data.vault).toHaveLength(groups)
  })

  it.each(['other-member', 'same-member'])('新建清单的旧账号回执不进入新账号列表（成员 %s）', async member => {
    const session = useSessionStore()
    session.account = { accountId: 'old-account', member: { id: 'same-member' } } as never
    const created = { ...data.projects[0]!, id: 'created-in-old-account', name: '旧账号新清单' }
    let finish!: (project: typeof created) => void
    vi.mocked(apiCreateProject).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const pending = data.addProject({ name: created.name, area: '', goal: '', visAll: false })
    session.account = { accountId: 'new-account', member: { id: member } } as never
    const current = { ...data.projects[0]!, id: 'new-account-list', name: '新账号清单' }
    data.projects = [current]
    finish(created)
    expect(await pending).toEqual(created)
    expect(data.projects).toEqual([current])
  })

  it('同账号新建清单仍在服务端确认后进入列表', async () => {
    const created = { ...data.projects[0]!, id: 'confirmed-list', name: '服务端已保存清单' }
    let finish!: (project: typeof created) => void
    vi.mocked(apiCreateProject).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const pending = data.addProject({ name: created.name, area: '', goal: '', visAll: false })
    expect(data.projectById(created.id)).toBeUndefined()
    finish(created); await pending
    expect(data.projects[0]).toEqual(created)
  })

  it('新建响应迟到时继续串行保存最新输入，不回灌旧正文', async () => {
    let confirm!: (task: Task) => void
    putTask.mockImplementationOnce(() => new Promise(resolve => { confirm = resolve }))
    putTask.mockImplementationOnce(savedTask)
    const creating = data.addTask({ title: '新任务', project: 'p1', pr: 'P2', owner: 'm1', due: '', desc: '最初正文' })
    const original = JSON.parse(JSON.stringify(data.tasks[0]!)) as Task
    expect(original.due).toBe('')
    data.patchTask(original.id, { desc: '请求期间继续写的正文' })
    confirm(original)
    const result = await creating
    expect(result.persisted).toBe(true)
    expect(data.taskById(original.id)?.desc).toBe('请求期间继续写的正文')
    expect(putTask).toHaveBeenCalledTimes(2)
    expect(putTask.mock.calls[1]?.[1].desc).toBe('请求期间继续写的正文')
  })

  it('创建保持未指定日期，同时保留显式日期', async () => {
    putTask.mockImplementation(savedTask)
    const result = await data.addTask({ title:'无日期收集',project:'',pr:'P2',owner:'m1',due:'',desc:'' },'undated-inbox')
    expect(result.persisted).toBe(true)
    expect(putTask.mock.calls[0]?.[1].due).toBe('')
    expect(data.taskById('undated-inbox')?.due).toBe('')
    const planned = await data.addTask({ title:'今日安排',project:'',pr:'P2',owner:'m1',due:todayIso(),desc:'' },'dated-inbox')
    expect(planned.task.due).toBe(todayIso())
    const range = await data.addTask({ title:'只安排执行',project:'p1',pr:'P1',owner:'m1',due:'',desc:'',startAt:'2026-11-04T09:00',endAt:'2026-11-04T10:00' })
    expect(range.task.due).toBe('')
    expect(putTask.mock.calls[2]?.[1].due).toBe('')
  })

  it('保存期间新增子任务时只接收服务端编号，不覆盖较新的编辑', async () => {
    const task = data.tasks[0]!
    task.subs = [{ id: 's-original', text: '旧标题', done: false }]
    let confirm!: (task: Task) => void
    putTask.mockImplementationOnce(() => new Promise(resolve => { confirm = resolve }))
    putTask.mockImplementationOnce(async (_id, value) => ({ ...value, number: 0, subs: value.subs.map(s => ({ ...s, number: s.id === 's-original' ? 1 : 2 })) }))
    data.updateSub(task.id, 's-original', { text: '第一次修改' })
    const firstSave = data.flushTask(task.id)
    const snapshot = JSON.parse(JSON.stringify(task)) as Task
    data.updateSub(task.id, 's-original', { text: '继续修改' })
    data.addSub(task.id, '新子任务')
    confirm({ ...snapshot, number: 0, subs: snapshot.subs.map(s => ({ ...s, number: 1 })) })
    await firstSave
    await flushPromises()
    expect(task.number).toBe(0)
    expect(task.subs.find(s => s.id === 's-original')).toMatchObject({ number: 1, text: '继续修改' })
    expect(task.subs[task.subs.length - 1]).toMatchObject({ text: '新子任务', number: 2 })
  })

  it('截图开发需求生成待确认草稿，拒绝覆盖现有编辑', async () => {
    useUiStore().openNewTask()
    const w = mount(NewTaskModal, { global: { stubs: { MarkdownEditor: true } } })
    const offer = () => window.dispatchEvent(new CustomEvent('wao-task-screenshot', { cancelable: true,
      detail: { file: new File(['sample'], 'sample.png'), brief: '滚轮调整线宽' } }))
    try {
      await w.get('.title-input').setValue('原有任务')
      expect(offer()).toBe(true)
      await w.get('.title-input').setValue('')
      expect(offer()).toBe(false)
      await flushPromises()
      expect(w.get('.title-input').element).toHaveProperty('value', '滚轮调整线宽')
      expect(w.text()).toContain('待插入截图')
      expect((w.vm as unknown as { desc: string }).desc).toContain('验收条件')
      expect(offer()).toBe(true)
      expect(putTask).not.toHaveBeenCalled()
    } finally { w.unmount() }
  })

  it('非模态浮层收起与Esc只保留草稿，重开不丢标题且不创建任务', async () => {
    const ui = useUiStore(); ui.openNewTask()
    let w = mount(NewTaskModal, { global: { stubs: { MarkdownEditor: true } } })
    expect(w.find('.mask').exists()).toBe(false)
    expect(w.get('[role="dialog"]').attributes('aria-modal')).toBeUndefined()
    await w.get('.title-input').setValue('浮层草稿保持')
    await w.get('.close').trigger('click')
    expect(ui.modal).toBeNull()
    expect(putTask).not.toHaveBeenCalled()
    w.unmount(); ui.openNewTask()
    w = mount(NewTaskModal, { global: { stubs: { MarkdownEditor: true } } })
    expect(w.get('.title-input').element).toHaveProperty('value', '浮层草稿保持')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(ui.modal).toBeNull()
    expect(putTask).not.toHaveBeenCalled()
    w.unmount()
  })

  it('草稿存储失败时不能通过关闭或切换小记丢失内存输入', async () => {
    const ui = useUiStore(); ui.openNewTask()
    const w = mount(NewTaskModal, { global: { stubs: { MarkdownEditor: true } } })
    const blocked = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
    await w.get('.title-input').setValue('尚未持久化的输入')
    await w.get('.close').trigger('click')
    ui.openModal('note'); ui.closeModal()
    expect(ui.modal).toBe('task')
    expect(w.get('.title-input').element).toHaveProperty('value', '尚未持久化的输入')
    blocked.mockRestore()
    await w.get('.close').trigger('click')
    expect(ui.modal).toBeNull()
    w.unmount()
  })

  it('新建默认不设置截止，保存后仍为空', async () => {
    putTask.mockImplementation((id, task) => savedTask(id, task))
    const wrapper = mount(NewTaskModal, { global: { stubs: { MarkdownEditor: true } } })
    expect(wrapper.get<HTMLInputElement>('[aria-label="截止日期"]').element.value).toBe('')
    await wrapper.get('[aria-label="截止日期"]').setValue('2026-11-04')
    await wrapper.get('[aria-label="截止日期"]').setValue('')
    await wrapper.find('.title-input').setValue('不排期的任务')
    await wrapper.find('.foot .btn-primary').trigger('click')
    await flushPromises()
    expect(data.tasks[0]).toMatchObject({ title: '不排期的任务', due: '', start: '', startAt: null, endAt: null })
    wrapper.unmount()
  })

  it('日历选定执行日期不自动补截止，显式截止独立于执行时段', async () => {
    const ui = useUiStore()
    ui.openModal('task'); ui.modalScheduleDate = '2026-10-07'
    putTask.mockImplementation(savedTask)
    let w = mount(NewTaskModal, { global: { stubs: { MarkdownEditor: true } } })
    await w.get('.title-input').setValue('无截止的全天安排')
    await w.get('.foot .btn-primary').trigger('click'); await flushPromises()
    expect(data.tasks[0]).toMatchObject({ start: '2026-10-07', due: '', startAt: null, endAt: null })
    w.unmount()
    ui.openModal('task', '', '', '2026-10-07T23:00', '2026-10-08T02:00')
    w = mount(NewTaskModal, { global: { stubs: { MarkdownEditor: true } } })
    await w.get('.title-input').setValue('周三执行周五截止')
    await w.get('[aria-label="截止日期"]').setValue('2026-10-09')
    await w.get('.foot .btn-primary').trigger('click'); await flushPromises()
    expect(data.tasks[0]).toMatchObject({ start: '2026-10-07', due: '2026-10-09', startAt: '2026-10-07T23:00', endAt: '2026-10-08T02:00' })
    w.unmount()
  })

  it('右上角新建等待服务端确认，再打开详情', async () => {
    useUiStore().openNewTask()
    let confirm!: (task: Task) => void
    putTask.mockImplementationOnce((_id, task) => new Promise((resolve) => { confirm = resolve; void task }))
    const wrapper = mount(NewTaskModal, { global: { stubs: { MarkdownEditor: true } } })
    const before = data.tasks.length

    await wrapper.find('.title-input').setValue('等待服务端确认的任务')
    void wrapper.find('.foot .btn-primary').trigger('click')
    await wrapper.vm.$nextTick()

    expect(data.tasks).toHaveLength(before + 1)
    expect(wrapper.find('.foot .btn-primary').text()).toContain('正在创建')
    expect(wrapper.find('.foot .btn-primary').attributes()).toHaveProperty('disabled')
    expect(wrapper.find('.close').attributes()).toHaveProperty('disabled')
    useUiStore().openModal('note'); useUiStore().closeModal()
    expect(useUiStore().modal).toBe('task')
    expect(useToastHost().items.some((item) => item.text.includes('已创建'))).toBe(false)

    confirm({ ...data.tasks[0]! })
    await flushPromises()

    expect(useToastHost().items.some((item) => item.text.includes('已创建'))).toBe(true)
    expect(useUiStore().openTaskId).toBe(data.tasks[0]!.id)
    wrapper.unmount()
  })

  it('象限入口预设优先级，隔离普通草稿并恢复自己的未提交内容', async () => {
    const original = JSON.stringify({ title: '普通入口草稿', pr: 'P2' })
    localStorage.setItem('wao-new-task-draft-v1', original)
    const ui = useUiStore()
    ui.openModal('task')
    ui.modalPriority = 'P1'
    let wrapper = mount(NewTaskModal, { global: { stubs: { MarkdownEditor: true } } })
    expect(wrapper.get('.title-input').element).toHaveProperty('value', '')
    await wrapper.get('.title-input').setValue('象限中的草稿')
    wrapper.unmount()
    expect(localStorage.getItem('wao-new-task-draft-v1')).toBe(original)
    wrapper = mount(NewTaskModal, { global: { stubs: { MarkdownEditor: true } } })
    expect(wrapper.get('.title-input').element).toHaveProperty('value', '象限中的草稿')
    putTask.mockImplementation(savedTask)
    await wrapper.get('.foot .btn-primary').trigger('click')
    await flushPromises()
    expect(data.tasks.find((task) => task.title === '象限中的草稿')?.pr).toBe('P1')
    expect(localStorage.getItem('wao-new-task-draft-v1')).toBe(original)
    expect(localStorage.getItem('wao-new-task-quadrant-P1-draft-v1')).toBeNull()
    wrapper.unmount()
  })

  it('文档待办使用来源项目和完整文字，不覆盖普通任务草稿；失败后同一任务重试', async () => {
    const original = JSON.stringify({ title: '普通任务未提交草稿', project: 'p1' })
    localStorage.setItem('wao-new-task-draft-v1', original)
    const ui = useUiStore()
    const target = data.projects.find((p) => p.id !== 'p1' && p.status !== '已完成')!
    ui.openModal('task', target.id)
    ui.modalTaskSeed = { draftKey: 'document-selection-test', title: '文档里的待办', desc: '完整选区\n\n来源文档：/kb/k3?doc=d7', sourceTitle: '来源文档', sourceUrl: '/kb/k3?doc=d7', sourceDocId: 'd7' }
    const wrapper = mount(NewTaskModal, { global: { stubs: { MarkdownEditor: true } } })
    expect(wrapper.get('.title-input').element).toHaveProperty('value', '文档里的待办')
    expect(wrapper.get('[aria-label="所属清单"]').element).toHaveProperty('value', target.id)
    await wrapper.get('.title-input').setValue('文档待办修改后标题')
    putTask.mockRejectedValueOnce(new Error('网络中断'))
    await wrapper.get('.foot .btn-primary').trigger('click')
    await flushPromises()
    const firstId = putTask.mock.calls[0]![0]
    expect(putTask.mock.calls[0]![1]).toMatchObject({ title: '文档待办修改后标题', project: target.id, docs: ['d7'], desc: '完整选区\n\n来源文档：/kb/k3?doc=d7' })
    expect(wrapper.get('[role="alert"]').text()).toContain('网络中断')
    expect(localStorage.getItem('wao-new-task-draft-v1')).toBe(original)
    expect(localStorage.getItem('document-selection-test:account:')).toContain('文档待办修改后标题')
    putTask.mockImplementationOnce(savedTask)
    await wrapper.get('.foot .btn-primary').trigger('click')
    await flushPromises()
    expect(putTask.mock.calls[1]![0]).toBe(firstId)
    expect(ui.openTaskId).toBeNull()
    expect(localStorage.getItem('document-selection-test:account:')).toBeNull()
    expect(localStorage.getItem('wao-new-task-draft-v1')).toBe(original)
    wrapper.unmount()
  })

  it('无关联清单的文档待办默认进入收集箱', async () => {
    const ui = useUiStore()
    ui.openModal('task')
    ui.modalTaskSeed = { draftKey: 'unbound-document-selection', title: '无项目待办', desc: '选区正文', sourceTitle: '个人文档', sourceUrl: '/kb/k3?doc=d7' }
    const wrapper = mount(NewTaskModal, { global: { stubs: { MarkdownEditor: true } } })
    expect(wrapper.get('[aria-label="所属清单"]').element).toHaveProperty('value','')
    putTask.mockImplementationOnce(savedTask)
    await wrapper.get('.foot .btn-primary').trigger('click')
    await flushPromises()
    expect(putTask.mock.calls[0]![1]).toMatchObject({ title:'无项目待办', project:'', desc:'选区正文' })
    wrapper.unmount()
  })

  it('浏览器拒绝草稿写入时保留表单并允许重试，不假报草稿已保存', async () => {
    const ui = useUiStore()
    ui.openModal('task', 'p1')
    ui.modalTaskSeed = { draftKey: 'blocked-document-draft', title: '草稿保存失败仍保留', desc: '完整原文', sourceTitle: '文档', sourceUrl: '/kb/k3?doc=d7' }
    const storage = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('QuotaExceededError') })
    const wrapper = mount(NewTaskModal, { global: { stubs: { MarkdownEditor: true } } })
    expect(wrapper.get('[role="alert"]').text()).toContain('草稿未能写入本机')
    expect(wrapper.get('.title-input').element).toHaveProperty('value', '草稿保存失败仍保留')
    storage.mockRestore()
    await wrapper.get('[role="alert"] button').trigger('click')
    expect(localStorage.getItem('blocked-document-draft:account:')).toContain('完整原文')
    wrapper.unmount()
  })

  it('失败时保留表单和草稿，重试同一任务成功且不重复插入', async () => {
    putTask.mockRejectedValueOnce(new Error('网络中断'))
    const wrapper = mount(NewTaskModal, { global: { stubs: { MarkdownEditor: true } } })
    const before = data.tasks.length

    await wrapper.find('.title-input').setValue('失败后仍可重试的任务')
    await wrapper.find('.foot .btn-primary').trigger('click')
    await flushPromises()

    const alert = wrapper.get('[role="alert"]')
    expect(alert.text()).toContain('网络中断')
    // 失败状态跟重试按钮都在手机贴底操作区里，不会滚到键盘后面。
    expect(alert.element.parentElement?.classList.contains('foot')).toBe(true)
    expect(wrapper.find('.title-input').element).toHaveProperty('value', '失败后仍可重试的任务')
    expect(wrapper.find('.foot .btn-primary').text()).toContain('重试创建')
    expect(localStorage.getItem('wao-new-task-draft-v1:account:')).toContain('失败后仍可重试的任务')
    expect(data.tasks).toHaveLength(before + 1)

    putTask.mockImplementationOnce(savedTask)
    await wrapper.find('.foot .btn-primary').trigger('click')
    await flushPromises()

    expect(data.tasks).toHaveLength(before + 1)
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(useToastHost().items.some((item) => item.text.includes('已创建'))).toBe(true)
    expect(useUiStore().openTaskId).toBeNull()
    wrapper.unmount()
  })

  it('弹窗重建后保留原任务标识，不把未确认任务创建第二遍', async () => {
    putTask.mockRejectedValueOnce(new Error('保存结果待确认'))
    let wrapper = mount(NewTaskModal, { global: { stubs: { MarkdownEditor: true } } })
    await wrapper.get('.title-input').setValue('重开后继续确认')
    await wrapper.get('.foot .btn-primary').trigger('click')
    await flushPromises()
    const firstId = putTask.mock.calls[0]![0]
    const count = data.tasks.length
    expect(firstId.length).toBeLessThanOrEqual(32)
    wrapper.unmount()
    wrapper = mount(NewTaskModal, { global: { stubs: { MarkdownEditor: true } } })
    expect(wrapper.get('.title-input').element).toHaveProperty('value', '重开后继续确认')
    putTask.mockImplementationOnce(savedTask)
    await wrapper.get('.foot .btn-primary').trigger('click')
    await flushPromises()
    expect(putTask.mock.calls[1]![0]).toBe(firstId)
    expect(data.tasks).toHaveLength(count)
    wrapper.unmount()
  })

  it('旧版无账号草稿保留原记录，明确恢复后才写入当前账号草稿', async () => {
    const legacy = JSON.stringify({ title: '升级前的草稿', desc: '不能丢失的正文', project: 'p1' })
    localStorage.setItem('wao-new-task-draft-v1', legacy)
    const wrapper = mount(NewTaskModal, { global: { stubs: { MarkdownEditor: true } } })
    expect(wrapper.get('.title-input').element).toHaveProperty('value', '')
    await wrapper.get('.source-note button').trigger('click')
    expect(wrapper.get('.title-input').element).toHaveProperty('value', '升级前的草稿')
    expect(localStorage.getItem('wao-new-task-draft-v1')).toBe(legacy)
    expect(localStorage.getItem('wao-new-task-draft-v1:account:')).toContain('不能丢失的正文')
    expect(putTask).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('表格标题加号原地创建、失败保留，输入法选词不误提交', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/projects/:id', component: { template: '<div />' } }] })
    await router.push('/projects/p1?view=list'); await router.isReady()
    const wrapper = mount(ProjectDetailView, { global: { plugins: [router] } })
    await wrapper.get('[aria-label="快速新建任务"]').trigger('click')
    const input = wrapper.get('.table-quick-add input')
    await input.setValue('标题即可创建')
    await input.trigger('keydown.enter', { isComposing: true })
    expect(putTask).not.toHaveBeenCalled()
    putTask.mockRejectedValueOnce(new Error('失败'))
    await input.trigger('keydown.enter'); await flushPromises()
    expect(input.element).toHaveProperty('value', '标题即可创建')
    const id = putTask.mock.calls[0]![0]
    // 再次点加号不丢弃失败输入。
    await wrapper.get('[aria-label="快速新建任务"]').trigger('click')
    expect(input.element).toHaveProperty('value', '标题即可创建')
    putTask.mockImplementationOnce(savedTask)
    await wrapper.get('.table-quick-add button').trigger('click'); await flushPromises()
    expect(putTask.mock.calls[1]![0]).toBe(id)
    expect(useUiStore().openTaskId).toBeNull()
    expect(input.element).toHaveProperty('value', '')
    wrapper.unmount()
  })

  it('分组快速新增失败时不清空输入，原地重试后仍只有一条任务', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/projects/:id', component: { template: '<div />' } }],
    })
    await router.push('/projects/p1?view=group')
    await router.isReady()
    putTask.mockRejectedValueOnce(new Error('服务不可用'))
    const wrapper = mount(ProjectDetailView, { global: { plugins: [router] } })
    const before = data.tasksByProject('p1').length

    await wrapper.find('.group-head .group-op').trigger('click')
    await wrapper.find('.group-add-row input').setValue('行内重试任务')
    await wrapper.find('.group-add-row input').trigger('keydown.enter')
    await flushPromises()

    expect(wrapper.get('.group-add-error').text()).toContain('输入仍保留')
    expect(wrapper.find('.group-add-row input').element).toHaveProperty('value', '行内重试任务')
    expect(wrapper.find('.group-add-done').text()).toBe('重试')
    expect(data.tasksByProject('p1')).toHaveLength(before + 1)

    putTask.mockImplementationOnce(savedTask)
    await wrapper.find('.group-add-done').trigger('click')
    await flushPromises()

    expect(wrapper.find('.group-add-error').exists()).toBe(false)
    expect(wrapper.find('.group-add-row input').element).toHaveProperty('value', '')
    expect(data.tasksByProject('p1')).toHaveLength(before + 1)
    wrapper.unmount()
  })

  it('Wave 9A 减噪结构：标题与描述立主角、删常驻教程废话、紧凑属性胶囊按需展开并支持快捷提交', async () => {
    putTask.mockImplementation(savedTask)
    const wrapper = mount(NewTaskModal, {
      global: {
        stubs: {
          MarkdownEditor: {
            props: ['modelValue', 'placeholder', 'readonly'],
            template: '<div class="md-placeholder-stub" :data-placeholder="placeholder" />',
          },
        },
      },
    })

    // 删除描述标签旁常驻操作指南，提示退入编辑器 placeholder
    expect(wrapper.find('.label-hint').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('敲 ## 变标题、- 变列表；粘贴或拖入的截图会插在光标处')
    expect(wrapper.get('.md-placeholder-stub').attributes('data-placeholder')).toContain('Markdown')

    // 标题+描述主角区位于紧凑属性胶囊栏之前
    const hero = wrapper.get('.task-hero').element
    const attrBar = wrapper.get('.task-attr-bar').element
    expect(hero.compareDocumentPosition(attrBar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    // 折叠态仅展示紧凑单行属性胶囊，排期详情默认收起
    const details = wrapper.get<HTMLDetailsElement>('.task-attr-details').element
    expect(details.open).toBe(false)
    const pills = wrapper.findAll('.task-attr-bar .task-pill')
    expect(pills.map((pill) => pill.text())).toEqual(['收集箱', '截止日期', 'P2', '执行时段', '类型与标签'])

    // 点按胶囊展开属性详情并可更新清单、截止日期、优先级、排期与标签
    await pills[1]!.trigger('click')
    expect(details.open).toBe(true)
    const quickToday = wrapper.findAll('.task-mini-chip').find((btn) => btn.text() === '今天')!
    await quickToday.trigger('click')
    expect(wrapper.findAll('.task-attr-bar .task-pill')[1]!.text()).toBe('截止 今天')

    await wrapper.get('[aria-label="优先级"]').setValue('P1')
    expect(wrapper.findAll('.task-attr-bar .task-pill')[2]!.text()).toBe('P1')

    await wrapper.get('[aria-label="所属清单"]').setValue(data.projects[0]!.id)
    expect(wrapper.findAll('.task-attr-bar .task-pill')[0]!.text()).toBe(data.projects[0]!.name)

    await wrapper.get('input[placeholder="用逗号分隔"]').setValue('设计，前端')
    expect(wrapper.findAll('.task-attr-bar .task-pill')[4]!.text()).toContain('标签 2')

    // 展开态内一键「收起」按钮可折叠属性面板
    await wrapper.get('.task-quick-due-row .task-mini-chip--collapse').trigger('click')
    expect(details.open).toBe(false)

    // 再次点按胶囊展开后，再点按同一胶囊亦可折叠收起
    await pills[1]!.trigger('click')
    expect(details.open).toBe(true)
    await pills[1]!.trigger('click')
    expect(details.open).toBe(false)

    // Ctrl+Enter 快捷提交（中文输入法组词态不误提交）
    await wrapper.get('.title-input').setValue('减噪标杆任务')
    await wrapper.get('.modal').trigger('keydown', { key: 'Enter', ctrlKey: true, isComposing: true })
    expect(putTask).not.toHaveBeenCalled()
    await wrapper.get('.modal').trigger('keydown', { key: 'Enter', ctrlKey: true })
    await flushPromises()
    expect(putTask).toHaveBeenCalledTimes(1)
    expect(data.tasks[0]).toMatchObject({
      title: '减噪标杆任务',
      project: data.projects[0]!.id,
      pr: 'P1',
      due: data.today,
    })
    wrapper.unmount()
  })
})

vi.mock('@/api/favorites', async original => ({ ...await original<typeof import('@/api/favorites')>(), fetchPreference: vi.fn().mockResolvedValue(''), savePreference: vi.fn().mockResolvedValue(undefined) }))
