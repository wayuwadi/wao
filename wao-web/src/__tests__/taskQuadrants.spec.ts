import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { ref } from 'vue'
import TaskQuadrantView from '@/components/task/TaskQuadrantView.vue'
import TodoView from '@/views/TodoLegacyView.vue'
import { TASK_QUADRANTS, foldQuadrantRows } from '@/utils/taskQuadrants'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import { seedDataStore } from './helpers/seedDataStore'

vi.mock('@/api/board', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/api/board')>(),
  apiPutTask: vi.fn(async (_id: string, task: import('@/types').Task) => JSON.parse(JSON.stringify(task))),
}))

describe('TODO 四象限', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    setActivePinia(createPinia())
    useSessionStore().accept({ accountId: 'quadrant-test', member: { id: 'quadrant-member', name: '测试成员', initial: '测', role: '', color: '' }, identities: [], createdAt: '' })
    const data = seedDataStore()
    const source = data.tasks[0]!
    data.tasks = TASK_QUADRANTS.map((quadrant, index) => ({
      ...source, id: `q${index}`, title: `任务${index}`, pr: quadrant.priority,
      owner: useSessionStore().currentUser.id, parts: [], status: '待办', subs: [],
    }))
  })

  function mountQuadrants(attachTo?: HTMLElement) {
    return mount(TaskQuadrantView, { attachTo, props: { tasks: useDataStore().tasks, selectedIds: [], showDone: false } })
  }

  it('任务右键与可见更多入口打开命中任务的操作', async () => {
    const wrapper = mountQuadrants()
    await wrapper.get('article').trigger('contextmenu', { clientX: 140, clientY: 120 })
    await flushPromises()
    expect(document.body.querySelector('[role="menu"]')?.getAttribute('aria-label')).toBe('任务：任务0的操作')
    const options = () => Array.from(document.querySelectorAll('[role="menu"] button'), b => b.getAttribute('aria-label'))
    const labels = options()
    expect(labels).toContain('完成任务')
    expect(labels).not.toContain('复制任务编号')
    expect(labels).not.toContain('已完成')
    await wrapper.get('article .quadrant-more').trigger('click')
    await flushPromises()
    expect(options()).toEqual(labels)
    const data = useDataStore()
    const flush = vi.spyOn(data, 'flushTask').mockResolvedValue()
    document.querySelector<HTMLButtonElement>('[role=menuitemradio][aria-label="待验证"]')!.click()
    await flushPromises()
    expect(data.tasks[0]).toMatchObject({ status: '待验证', pr: 'P0' })
    expect(flush).toHaveBeenCalledExactlyOnceWith('q0')
    wrapper.unmount()
  })

  it('同一象限中的父子项按各自优先级和进度显示，不再重复状态文字', async () => {
    const data = useDataStore()
    Object.assign(data.tasks[0]!, { status: '收集中' })
    Object.assign(data.tasks[1]!, { parentTaskId: 'q0', status: '进行中' })
    const wrapper = mountQuadrants()
    const circle = (id: string) => wrapper.get('#quadrant-item-' + id + ' .quadrant-complete .task-progress-circle')
    expect(circle('q0').find('.ri-checkbox-blank-circle-line').exists()).toBe(true)
    expect(circle('q1').find('.ri-progress-4-line').exists()).toBe(true)
    expect(circle('q1').attributes('title')).toBe('进行中 · P1 · 高优先级')
    const color = circle('q1').attributes('style')
    expect(color).not.toBe(circle('q0').attributes('style'))
    data.tasks[1]!.status = '待验证'
    await flushPromises()
    expect(circle('q1').find('.ri-progress-6-line').exists()).toBe(true)
    expect(circle('q1').attributes('style')).toBe(color)
    expect(wrapper.find('.quadrant-status').exists()).toBe(false)
    expect(data.tasks[0]!.status).toBe('收集中')
    wrapper.unmount()
  })

  it('P0–P3 分别且唯一归属四个象限，截止日期不改变映射', () => {
    const data = useDataStore()
    data.tasks[0]!.due = '2099-01-01'
    data.tasks[3]!.due = '2000-01-01'
    const wrapper = mountQuadrants()
    expect(wrapper.findAll('.quadrant')).toHaveLength(4)
    wrapper.findAll('.quadrant').forEach((section, index) => {
      expect(section.get('h2').text()).toBe(TASK_QUADRANTS[index]!.label)
      expect(section.findAll('article')).toHaveLength(1)
      expect(section.get('.quadrant-title').text()).toBe(`任务${index}`)
    })
    wrapper.unmount()
  })

  it('有无历史评论时，写评论和评论标记都排在行尾的添加子任务、更多操作之前', () => {
    const task = useDataStore().tasks[0]!
    task.comments = [{ who: task.owner, time: '昨天', text: '确认排期' }]
    useDataStore().tasks[1]!.comments = []
    const wrapper = mountQuadrants()
    try {
      const actions = (id: string) => wrapper.get('#quadrant-item-' + id)
        .findAll('.quick-comment, .follow-up-trigger, .add-subtask, .quadrant-more')
        .map(button => button.classes()[0])
      expect(actions('q0')).toEqual(['quick-comment', 'follow-up', 'add-subtask', 'quadrant-more'])
      expect(actions('q1')).toEqual(['quick-comment', 'add-subtask', 'quadrant-more'])
    } finally { wrapper.unmount() }
  })

  it('仅悬停和聚焦评论标记预览本项最新评论，跟随修改和删除并保留详情入口', async () => {
    const task = useDataStore().tasks[0]!
    task.comments = [
      { who: task.owner, time: '昨天', text: '先确认排期' },
      { who: task.owner, time: '今天', text: '已开始联调\n![截图](/api/images/demo/raw)' },
    ]
    const wrapper = mountQuadrants(document.body)
    try {
      const title = wrapper.get('.quadrant-title')
      const preview = () => document.body.querySelector('.comment-preview')?.textContent
      await title.trigger('mouseenter')
      await title.trigger('focus')
      expect(preview()).toBeUndefined()
      await title.trigger('mouseleave')
      const label = wrapper.get('.follow-up-trigger')
      await label.trigger('mouseenter')
      await vi.waitFor(() => expect(preview()).toContain('已开始联调'))
      const texts = () => Array.from(document.querySelectorAll('.comment-preview li p'), node => node.textContent)
      expect(texts()).toEqual(['已开始联调', '先确认排期'])
      const thumbnail = document.querySelector<HTMLButtonElement>('.comment-preview [aria-label="查看评论原图"]')!
      expect(thumbnail.querySelector('img')?.getAttribute('src')).toBe('/api/images/demo/raw')
      const prototype = HTMLDialogElement.prototype
      const previousShow = Object.getOwnPropertyDescriptor(prototype, 'showModal')
      const previousClose = Object.getOwnPropertyDescriptor(prototype, 'close')
      Object.defineProperty(prototype, 'showModal', { configurable: true, value(this: HTMLDialogElement) { this.open = true } })
      Object.defineProperty(prototype, 'close', { configurable: true, value(this: HTMLDialogElement) { this.open = false } })
      try {
        thumbnail.click()
        await vi.waitFor(() => expect(document.querySelector('dialog[open] img')?.getAttribute('src')).toBe('/api/images/demo/raw'))
        expect(useUiStore().openTaskId).not.toBe(task.id)
        document.querySelector<HTMLButtonElement>('button[aria-label="关闭原图"]')!.click()
        await vi.waitFor(() => expect(document.querySelector('dialog[open]')).toBeNull())
      } finally {
        if (previousShow) Object.defineProperty(prototype, 'showModal', previousShow)
        else Reflect.deleteProperty(prototype, 'showModal')
        if (previousClose) Object.defineProperty(prototype, 'close', previousClose)
        else Reflect.deleteProperty(prototype, 'close')
      }

      await label.trigger('mouseleave')
      await vi.waitFor(() => expect(label.attributes('aria-describedby')).toBeUndefined())
      const button = label.element as HTMLButtonElement
      button.blur()
      button.focus()
      await vi.waitFor(() => expect(label.attributes('aria-describedby')).toBeTruthy())
      task.comments[1]!.text = '联调完成'
      await vi.waitFor(() => expect(preview()).toContain('联调完成'))
      task.comments.pop()
      await vi.waitFor(() => expect(texts()).toEqual(['先确认排期']))
      task.comments.push(
        { who: task.owner, time: '2026-10-28T03:00:00Z', text: '已发布' },
        { who: task.owner, time: '2026-10-28T10:30:00+08:00', text: '验收通过' },
        { who: task.owner, time: '2026-10-28T10:00:00+08:00', text: '开始验收' },
        { who: task.owner, time: '2026-10-28T10:30:00+08:00', text: '已通知发布' },
      )
      await vi.waitFor(() => expect(texts()).toEqual(['已发布', '已通知发布', '验收通过']))
      task.comments.splice(1, 1)
      await vi.waitFor(() => expect(texts()).toEqual(['已通知发布', '验收通过', '开始验收']))
      await title.trigger('click')
      expect(useUiStore().openTaskId).toBeNull()
      expect(wrapper.get<HTMLTextAreaElement>('.detail-title-input').element.value).toBe(task.title)
    } finally { wrapper.unmount() }
  })

  it('拖到其他象限只改优先级，保存成功后位置与详情入口一致', async () => {
    const data = useDataStore()
    const before = JSON.stringify({ ...data.tasks[0], pr: null, activity: [] })
    const wrapper = mountQuadrants()
    await wrapper.get('[aria-label="任务：任务0"]').trigger('dragstart')
    await wrapper.findAll('.quadrant')[1]!.trigger('drop')
    await flushPromises()
    expect(data.tasks[0]!.pr).toBe('P1')
    expect(JSON.stringify({ ...data.tasks[0], pr: null, activity: [] })).toBe(before)
    expect(wrapper.findAll('.quadrant')[1]!.findAll('article')).toHaveLength(2)
    expect(data.taskSaveState('q0')).toBe('saved')
    await wrapper.findAll('.quadrant-title').find((button) => button.text() === '任务0')!.trigger('click')
    expect(wrapper.get<HTMLElement>('.quadrant-detail').element.style.gridColumn).toBe('1')
    expect(wrapper.get<HTMLTextAreaElement>('.detail-title-input').element.value).toBe('任务0')
    wrapper.unmount()
  })

  it('详情跟随点击侧，切换任务保留编辑，关闭后恢复原象限与焦点', async () => {
    const wrapper = mountQuadrants(document.body)
    const sections = wrapper.findAll('.quadrant')
    const title = (index: number) => sections[index]!.get('.quadrant-title')
    const field = () => wrapper.get<HTMLTextAreaElement>('.detail-title-input')
    try {
      await title(0).trigger('click')
      expect(wrapper.get<HTMLElement>('.quadrant-detail').element.style.gridColumn).toBe('2')
      expect(sections.map(item => item.isVisible())).toEqual([true, false, true, false])
      expect(wrapper.find('.checklist-list-pane').exists()).toBe(false)
      await field().setValue('已更新的标题')
      await wrapper.get('.child-composer input').setValue('尚未提交的子任务')
      await title(2).trigger('click')
      expect(field().element.value).toBe('任务2')
      await title(0).trigger('click')
      expect(field().element.value).toBe('已更新的标题')
      expect(wrapper.get<HTMLInputElement>('.child-composer input').element.value).toBe('尚未提交的子任务')
      await field().trigger('keydown', { key: 'Escape' })
      expect(wrapper.find('.quadrant-detail').exists()).toBe(false)
      expect(document.activeElement).toBe(title(0).element)
      await sections[3]!.get('article').trigger('keydown', { key: 'Enter' })
      expect(sections.map(item => item.isVisible())).toEqual([false, true, false, true])
      expect(field().element.value).toBe('任务3')
      await wrapper.get('[aria-label="关闭任务详情"]').trigger('click')
      expect(sections.every(item => item.isVisible())).toBe(true)
      expect(useUiStore().openTaskId).toBeNull()
    } finally { wrapper.unmount() }
  })

  it.each([0, 1])('再次点击同一任务收起对侧详情，恢复焦点和未提交的草稿（象限 %i）', async index => {
    const wrapper = mountQuadrants(document.body)
    const sections = wrapper.findAll('.quadrant')
    const row = sections[index]!.get('article')
    const title = row.get('.quadrant-title')
    try {
      await title.trigger('click')
      expect(title.attributes('aria-pressed')).toBe('true')
      await wrapper.get('.child-composer input').setValue('保留的草稿')
      await title.trigger('click')
      expect(wrapper.find('.quadrant-detail').exists()).toBe(false)
      expect(title.attributes('aria-pressed')).toBe('false')
      expect(sections.every(section => section.isVisible())).toBe(true)
      expect(document.activeElement).toBe(title.element)
      await row.trigger('click')
      expect(wrapper.get<HTMLInputElement>('.child-composer input').element.value).toBe('保留的草稿')
      await row.get('.quadrant-task-body').trigger('click')
      expect(wrapper.find('.quadrant-detail').exists()).toBe(false)
      await row.trigger('keydown', { key: 'Enter' })
      expect(wrapper.find('.quadrant-detail').exists()).toBe(true)
      await row.trigger('keydown', { key: 'Enter' })
      expect(wrapper.find('.quadrant-detail').exists()).toBe(false)
    } finally { wrapper.unmount() }
  })

  it('移向详情和编辑时保持展开，点击空白后能切到另一列，草稿仍在', async () => {
    const wrapper = mountQuadrants(document.body)
    const sections = wrapper.findAll('.quadrant')
    const opened = () => wrapper.find('.quadrant-detail').exists()
    try {
      await sections[0]!.get('.quadrant-title').trigger('click')
      await sections[0]!.get('article').trigger('mouseleave')
      await wrapper.get('.detail-title-input').trigger('click')
      await wrapper.get('.child-composer input').setValue('保留子任务草稿')
      expect(opened()).toBe(true)
      await sections[2]!.get('.quadrant-list').trigger('click')
      expect(opened()).toBe(false)
      expect(sections.every(section => section.isVisible())).toBe(true)
      await sections[1]!.get('.quadrant-title').trigger('click')
      expect(wrapper.get<HTMLElement>('.quadrant-detail').element.style.gridColumn).toBe('1')
      await wrapper.get('.quadrants').trigger('click')
      expect(opened()).toBe(false)
      await sections[0]!.get('.quadrant-title').trigger('click')
      expect(wrapper.get<HTMLInputElement>('.child-composer input').element.value).toBe('保留子任务草稿')
      await wrapper.get('.detail-scroll').trigger('click')
      expect(opened()).toBe(false)
    } finally { wrapper.unmount() }
  })

  it('空象限提示和标题栏空白也能收起详情，点击操作按钮不会收起', async () => {
    const wrapper = mountQuadrants()
    try {
      await wrapper.setProps({ tasks: useDataStore().tasks.slice(0, 2) })
      const task = wrapper.get('#quadrant-item-q0 .quadrant-title')
      await task.trigger('click')
      await wrapper.get('[aria-label="在重要紧急新建任务"]').trigger('click')
      expect(wrapper.find('.quadrant-detail').exists()).toBe(true)
      await wrapper.get('.quadrant-empty span').trigger('click')
      expect(wrapper.find('.quadrant-detail').exists()).toBe(false)
      await task.trigger('click')
      await wrapper.get('.quadrant > header').trigger('click')
      expect(wrapper.find('.quadrant-detail').exists()).toBe(false)
    } finally { wrapper.unmount() }
  })

  it('放大象限中保留分栏，移除当前任务后自动收起详情', async () => {
    const wrapper = mountQuadrants(document.body)
    try {
      await wrapper.get('[aria-label="放大重要不紧急"]').trigger('click')
      await wrapper.get('#quadrant-item-q1 .quadrant-title').trigger('click')
      expect(wrapper.get<HTMLElement>('.quadrant-detail').element.style.gridColumn).toBe('1')
      expect(wrapper.findAll('.quadrant').filter(item => item.isVisible())).toHaveLength(1)
      await wrapper.setProps({ tasks: useDataStore().tasks.filter(task => task.id !== 'q1') })
      expect(wrapper.find('.quadrant-detail').exists()).toBe(false)
      expect(wrapper.get('[aria-label="还原重要不紧急"]').isVisible()).toBe(true)
    } finally { wrapper.unmount() }
  })

  it('云端写入挂起时不显示整组保存提示，允许立即撤销勾选', async () => {
    const data = useDataStore()
    const flush = vi.spyOn(data, 'flushTask').mockReturnValue(new Promise(() => {}))
    const wrapper = mountQuadrants()
    await wrapper.get('[aria-label="完成任务 任务0"]').trigger('click')
    expect(wrapper.text()).not.toContain('保存中')
    expect(wrapper.find('.quadrant-save').exists()).toBe(false)
    await wrapper.get('[aria-label="重新打开 任务0"]').trigger('click')
    expect(data.tasks[0]!.status).toBe('待办')
    expect(flush).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('保存中禁止重复修改，失败保留本地值并支持重试', async () => {
    const data = useDataStore()
    const state = ref<'idle' | 'saving' | 'error' | 'saved'>('idle')
    vi.spyOn(data, 'taskSaveState').mockImplementation(() => state.value)
    let finish: (() => void) | undefined
    const flush = vi.spyOn(data, 'flushTask').mockImplementationOnce(() => {
      state.value = 'saving'
      return new Promise<void>((resolve) => { finish = resolve })
    })
    const wrapper = mountQuadrants()
    await wrapper.get('[aria-label="任务：任务0"]').trigger('dragstart')
    await wrapper.findAll('.quadrant')[3]!.trigger('drop')
    expect(wrapper.get('[aria-label="任务：任务0"]').attributes('draggable')).toBe('false')
    state.value = 'error'
    finish?.()
    await flushPromises()
    expect(data.tasks[0]!.pr).toBe('P3')
    expect(wrapper.text()).toContain('保存尚未确认，内容已留在本机')
    flush.mockImplementationOnce(async () => { state.value = 'saved' })
    const retryButtons = wrapper.findAll('.quadrant-save button')
    await retryButtons[retryButtons.length - 1]!.trigger('click')
    await flushPromises()
    expect(flush).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).not.toContain('重试保存')
    wrapper.unmount()
  })

  it('拖动调整优先级，取消拖动不留下一次误操作', async () => {
    const wrapper = mountQuadrants()
    await wrapper.get('article').trigger('dragstart')
    await wrapper.findAll('.quadrant')[2]!.trigger('drop')
    await flushPromises()
    expect(useDataStore().tasks[0]!.pr).toBe('P2')
    await wrapper.get('article').trigger('dragstart')
    await wrapper.get('article').trigger('dragend')
    const snapshot = useDataStore().tasks.map((task) => task.pr)
    await wrapper.findAll('.quadrant')[3]!.trigger('drop')
    expect(useDataStore().tasks.map((task) => task.pr)).toEqual(snapshot)
    wrapper.unmount()
  })

  it('任务标题自身可启动拖动，批量选择期间禁止拖动', async () => {
    const wrapper = mountQuadrants()
    const title = wrapper.get('.quadrant-title')
    expect(title.attributes('draggable')).toBe('true')
    await title.trigger('dragstart')
    await wrapper.findAll('.quadrant')[1]!.trigger('drop')
    await flushPromises()
    expect(useDataStore().tasks[0]!.pr).toBe('P1')
    await wrapper.setProps({ selectionMode: true })
    expect(wrapper.findAll('.quadrant-title').every((button) => button.attributes('draggable') === 'false')).toBe(true)
    wrapper.unmount()
  })

  it('完成默认收起，展开后可见；筛选后只保留匹配任务', async () => {
    const data = useDataStore()
    data.tasks[0]!.status = '已完成'
    const wrapper = mount(TodoView)
    await wrapper.get('.workspace-switch button:last-child').trigger('click')
    await wrapper.findAll('.seg-btn').find((button) => button.text().includes('四象限'))!.trigger('click')
    expect(wrapper.findAll('article')).toHaveLength(3)
    await wrapper.get('.quadrant-toolbar button').trigger('click')
    expect(wrapper.findAll('article')).toHaveLength(4)
    expect(wrapper.text()).not.toContain('批量选择')
    expect(wrapper.text()).not.toContain('全选当前可见')
    await wrapper.get('.quadrant-toolbar button').trigger('click')
    await wrapper.findAll('.mt-toolbar > button').find((button) => button.text() === '我参与')!.trigger('click')
    expect(wrapper.findAll('.quadrant-empty')).toHaveLength(4)
    wrapper.unmount()
  })

  it('会话内记住四象限偏好，损坏或不可用的存储安全回退', async () => {
    const wrapper = mount(TodoView)
    expect(wrapper.get('.workspace-switch button:first-child').attributes('aria-pressed')).toBe('true')
    await wrapper.get('.workspace-switch button:last-child').trigger('click')
    await wrapper.findAll('.seg-btn').find((button) => button.text().includes('四象限'))!.trigger('click')
    const preferenceKey = 'wao-browse-v1:quadrant-test:quadrant-member:todo'
    expect(JSON.parse(sessionStorage.getItem(preferenceKey)!).taskView).toBe('quadrant')
    wrapper.unmount()
    const restored = mount(TodoView)
    expect(restored.find('.quadrants').exists()).toBe(true)
    restored.unmount()
    sessionStorage.setItem(preferenceKey, JSON.stringify({ taskView: 'invalid' }))
    const corrupt = mount(TodoView)
    expect(corrupt.find('.quadrants').exists()).toBe(false)
    expect(corrupt.find('.trow').exists()).toBe(true)
    corrupt.unmount()
    const broken = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('禁止存储') })
    const blocked = mount(TodoView)
    await blocked.get('.workspace-switch button:last-child').trigger('click')
    expect(blocked.find('.quadrants').exists()).toBe(false)
    expect(blocked.find('.trow').exists()).toBe(true)
    blocked.unmount()
    broken.mockRestore()
  })

  it('完成勾选不会批量选择，缓冲后归档且可重新打开', async () => {
    vi.useFakeTimers()
    const wrapper = mountQuadrants()
    await wrapper.get('[aria-label="完成任务 任务0"]').trigger('click')
    await vi.advanceTimersByTimeAsync(50)
    expect(useDataStore().tasks[0]!.status).toBe('已完成')
    expect(wrapper.emitted('select')).toBeUndefined()
    expect(wrapper.find('[aria-label="重新打开 任务0"]').exists()).toBe(true)
    await vi.advanceTimersByTimeAsync(3000)
    expect(wrapper.find('[aria-label="重新打开 任务0"]').exists()).toBe(false)
    await wrapper.setProps({ showDone: true })
    await wrapper.get('[aria-label="重新打开 任务0"]').trigger('click')
    await vi.advanceTimersByTimeAsync(50)
    expect(useDataStore().tasks[0]!.status).toBe('待办')
    wrapper.unmount()
    vi.useRealTimers()
  })

  it('完成保存失败时不隐藏任务，重试成功后才归档', async () => {
    vi.useFakeTimers()
    const data = useDataStore()
    const state = ref<'idle' | 'error' | 'saved'>('idle')
    vi.spyOn(data, 'taskSaveState').mockImplementation((id) => id === 'q0' ? state.value : 'idle')
    const flush = vi.spyOn(data, 'flushTask').mockImplementationOnce(async () => { state.value = 'error' })
    const wrapper = mountQuadrants()
    await wrapper.get('[aria-label="完成任务 任务0"]').trigger('click')
    await vi.advanceTimersByTimeAsync(3100)
    expect(wrapper.find('[aria-label="重新打开 任务0"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('保存尚未确认，内容已留在本机')
    flush.mockImplementationOnce(async () => { state.value = 'saved' })
    await wrapper.get('.quadrant-save button').trigger('click')
    await vi.advanceTimersByTimeAsync(50)
    expect(wrapper.find('[aria-label="重新打开 任务0"]').exists()).toBe(false)
    wrapper.unmount()
    vi.useRealTimers()
  })

  it('放大与还原保持任务不变，每格新建带入对应优先级', async () => {
    const wrapper = mountQuadrants()
    const before = JSON.stringify(useDataStore().tasks)
    await wrapper.get('[aria-label="放大重要不紧急"]').trigger('click')
    expect(wrapper.findAll('.quadrant').filter((section) => section.isVisible())).toHaveLength(1)
    await wrapper.get('[aria-label="还原重要不紧急"]').trigger('click')
    expect(wrapper.get('.quadrants').classes()).not.toContain('expanded')
    expect(wrapper.findAll('.quadrant').filter((section) => (section.element as HTMLElement).style.display !== 'none')).toHaveLength(4)
    for (const quadrant of TASK_QUADRANTS) {
      await wrapper.get(`[aria-label="在${quadrant.label}新建任务"]`).trigger('click')
      expect(wrapper.find(`[aria-label="${quadrant.label}任务名称"]`).exists()).toBe(true)
      expect(useUiStore().modal).not.toBe('task')
    }
    useUiStore().openModal('task')
    expect(useUiStore().modalPriority).toBeNull()
    useUiStore().closeModal()
    useUiStore().openModal('task')
    expect(useUiStore().modalPriority).toBeNull()
    expect(JSON.stringify(useDataStore().tasks)).toBe(before)
    wrapper.unmount()
  })
})

it('日视图中省略的祖先仍划分分支，折叠时只统计本日后代与已完成数', () => {
  const rows = [
    { id: 'root', depth: 0, done: false }, { id: 'a', depth: 1, done: true }, { id: 'a1', depth: 2, done: false },
    { id: 'b', depth: 1, done: true }, { id: 'b1', depth: 2, done: true }, { id: 'next', depth: 0, done: false },
  ]
  const result = foldQuadrantRows(rows, new Set(['a']), row => row.id !== 'b', row => row.done)
  expect(result.map(row => [row.id, row.descendantCount, row.doneDescendantCount])).toEqual([
    ['root', 3, 2], ['a', 1, 0], ['b1', 0, 0], ['next', 0, 0],
  ])
})

it('四象限子任务折叠胶囊位于标题后不撕裂对齐、不渲染冗余 ↳，并展示已完成/总数进度与父子视觉层级', async () => {
  const data = useDataStore()
  const base = data.tasks[0]!
  data.tasks = [
    { ...base, id: 'plain', title: '无子任务项', pr: 'P1', status: '待办', subs: [] },
    { ...base, id: 'parent', title: '带子任务父项', pr: 'P1', status: '待办', subs: [] },
    { ...base, id: 'c1', title: '子任务已完成', pr: 'P2', status: '已完成', parentTaskId: 'parent', subs: [] },
    { ...base, id: 'c2', title: '子任务进行中', pr: 'P2', status: '进行中', parentTaskId: 'parent', subs: [] },
  ]
  const wrapper = mount(TaskQuadrantView, {
    props: { tasks: data.tasks, selectedIds: ['parent'], showDone: true, stateKey: 'test:subtask-layout' },
  })
  try {
    const parentRow = wrapper.get('#quadrant-item-parent')
    const titleGroupChildren = Array.from(parentRow.get('.quadrant-title-group').element.children).map(el => el.className)
    expect(titleGroupChildren[0]).toContain('quadrant-title')
    expect(titleGroupChildren[1]).toContain('quadrant-branch-toggle')
    const toggle = parentRow.get('.quadrant-branch-toggle')
    expect(toggle.attributes('aria-expanded')).toBe('true')
    expect(toggle.text()).toBe('1/2')
    expect(parentRow.classes()).toContain('is-expanded-parent')
    expect(parentRow.find('.parent-tree-stem').exists()).toBe(true)
    expect(parentRow.find('.task-progress-circle.is-md').exists()).toBe(true)

    const c1Row = wrapper.get('#quadrant-item-c1')
    const c2Row = wrapper.get('#quadrant-item-c2')
    expect(wrapper.findAll('.parent-arrow')).toHaveLength(0)
    expect(c1Row.text()).not.toContain('↳')
    expect(c2Row.text()).not.toContain('↳')
    expect(c1Row.classes()).toEqual(expect.arrayContaining(['is-subtask', 'done', 'is-parent-selected']))
    expect(c2Row.classes()).toEqual(expect.arrayContaining(['is-subtask', 'is-parent-selected', 'is-last-in-family']))
    expect(c1Row.find('.task-progress-circle.is-sm').exists()).toBe(true)
    expect(c1Row.find('.subtask-guide.is-branch').attributes('style')).toContain('--guide-level: 0')
    expect(c2Row.find('.subtask-guide.is-last').attributes('style')).toContain('--guide-level: 0')

    await toggle.trigger('click')
    expect(wrapper.get('#quadrant-item-parent .quadrant-branch-toggle').attributes('aria-expanded')).toBe('false')
    expect(wrapper.get('#quadrant-item-parent .quadrant-branch-toggle').text()).toBe('1/2')
    expect(wrapper.find('#quadrant-item-c1').exists()).toBe(false)
    expect(wrapper.find('#quadrant-item-c2').exists()).toBe(false)
  } finally {
    wrapper.unmount()
  }
})
