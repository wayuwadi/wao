import { beforeEach, expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import QuadrantQuickAdd from '@/components/task/QuadrantQuickAdd.vue'
import { seedDataStore } from './helpers/seedDataStore'
import { useDataStore } from '@/stores/data'

beforeEach(() => {
  localStorage.clear()
  setActivePinia(createPinia())
  const data = seedDataStore()
  data.projects.push({ ...data.projects[0]!, id: 'current-list', name: '当前清单' })
})
const mountAdd = () => mount(QuadrantQuickAdd, { props: { priority: 'P1', projectId: 'current-list', label: '重要不紧急' } })

it('在当前清单及对应象限创建，失败后重试同一任务且保留输入', async () => {
  const data = useDataStore()
  const add = vi.spyOn(data, 'addTask').mockImplementation(async (payload, id) => {
    const task = { ...data.tasks[0]!, ...payload, id: id! }
    data.tasks.push(task)
    return { task, persisted: false }
  })
  const flush = vi.spyOn(data, 'flushTask').mockResolvedValue()
  vi.spyOn(data, 'taskSaveState').mockReturnValue('saved')
  const w = mountAdd()
  await w.get('input').setValue('测试象限任务')
  await w.get('form').trigger('submit'); await flushPromises()
  expect(add).toHaveBeenCalledWith(expect.objectContaining({ project: 'current-list', pr: 'P1', title: '测试象限任务' }), expect.any(String))
  expect(w.get('input').element.value).toBe('测试象限任务')
  expect(w.get('[role="alert"]').text()).toContain('重试')
  await w.get('form').trigger('submit'); await flushPromises()
  expect(add).toHaveBeenCalledTimes(1)
  expect(flush).toHaveBeenCalledWith(add.mock.calls[0]![1])
  expect(w.get('input').element.value).toBe('')
  w.unmount()
})

it('空标题不创建，关闭再打开恢复未提交草稿，中文输入确认不提交', async () => {
  const add = vi.spyOn(useDataStore(), 'addTask')
  let w = mountAdd()
  await w.get('input').setValue('  '); await w.get('form').trigger('submit')
  expect(add).not.toHaveBeenCalled()
  await w.get('input').setValue('未提交草稿')
  await w.get('input').trigger('keydown', { key: 'Enter', isComposing: true })
  expect(add).not.toHaveBeenCalled()
  await w.get('input').trigger('keydown', { key: 'Enter', keyCode: 229 })
  await w.get('input').trigger('compositionstart')
  await w.get('input').trigger('keydown', { key: 'Escape' })
  await w.get('form').trigger('submit')
  expect(add).not.toHaveBeenCalled();expect(w.emitted('close')).toBeUndefined()
  await w.get('input').trigger('compositionend')
  w.unmount(); w = mountAdd()
  expect(w.get('input').element.value).toBe('未提交草稿')
  w.unmount()
})

it('象限默认单行，展开选项后 Esc 收起并保留日期和优先级，回车直接添加', async () => {
  const data = useDataStore()
  const add = vi.spyOn(data, 'addTask').mockResolvedValue({ task: data.tasks[0]!, persisted: true })
  const w = mount(QuadrantQuickAdd, { attachTo: document.body, props: { priority: 'P1', projectId: '', label: '重要不紧急' } })
  try {
    const options = w.get('[aria-label="任务选项"]')
    const due = w.get<HTMLInputElement>('[aria-label="截止日期"]')
    const title = w.get('input')
    expect(options.attributes('aria-expanded')).toBe('false')
    expect(due.isVisible()).toBe(false)
    expect(w.find('summary').exists()).toBe(false)
    await options.trigger('click')
    expect(due.isVisible()).toBe(true)
    await due.setValue('2030-03-20')
    await w.get('[aria-label="优先级"]').setValue('P2')
    await due.trigger('keydown', { key: 'Escape' })
    expect(due.isVisible()).toBe(false)
    expect(document.activeElement).toBe(title.element)
    expect(w.emitted('close')).toBeUndefined()
    await title.setValue('确认路线')
    await title.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(add).toHaveBeenCalledWith(expect.objectContaining({ title: '确认路线', due: '2030-03-20', pr: 'P2' }), expect.any(String))
    expect(title.element.value).toBe('')
    await title.trigger('keydown', { key: 'Escape' })
    expect(w.emitted('close')).toHaveLength(1)
  } finally { w.unmount() }
})

it('空输入框失焦时不挪动下方任务，点外部才收起，有正文时保留', async () => {
  const w = mount(QuadrantQuickAdd, { attachTo: document.body, props: { priority: 'P1', projectId: '', label: '重要不紧急' } })
  try {
    const title = w.get('input')
    title.element.blur()
    expect(w.emitted('close')).toBeUndefined()
    await w.get('.options').trigger('click')
    expect(w.emitted('close')).toBeUndefined()
    await title.setValue('保留的草稿')
    document.body.click()
    expect(w.emitted('close')).toBeUndefined()
    await title.setValue('')
    document.body.click()
    expect(w.emitted('close')).toHaveLength(1)
  } finally { w.unmount() }
})

it('侧栏快捷添加仍使用原有展开入口', () => {
  const w = mount(QuadrantQuickAdd, { props: { navigation: true, priority: 'P2', projectId: '', label: '快捷' } })
  try {
    expect(w.get('details summary').text()).toContain('清单、日期、优先级与标签')
    expect(w.find('.options').exists()).toBe(false)
  } finally { w.unmount() }
})

it('展开属性里的标签输入法确认也不会提交整个象限表单', async () => {
  const data = useDataStore()
  const add = vi.spyOn(data, 'addTask').mockResolvedValue({ task: data.tasks[0]!, persisted: false })
  const w = mountAdd()
  try {
    await w.get('input').setValue('等待填写标签')
    await w.get('[aria-label="任务选项"]').trigger('click')
    const tags = w.get('input[placeholder="用逗号分隔"]')
    await tags.trigger('compositionstart')
    await tags.trigger('keydown', { key: 'Enter' })
    await w.get('form').trigger('submit')
    expect(add).not.toHaveBeenCalled()
    await tags.trigger('compositionend')
    const event = new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true, cancelable: true })
    tags.element.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    await w.get('form').trigger('submit'); await flushPromises()
    expect(add).toHaveBeenCalledTimes(1)
  } finally { w.unmount() }
})

it.each([true, false])('象限保存结束恢复输入焦点（保存成功：%s）', async persisted => {
  const data = useDataStore()
  let finish!: (result: Awaited<ReturnType<typeof data.addTask>>) => void
  vi.spyOn(data, 'addTask').mockReturnValue(new Promise(resolve => { finish = resolve }))
  const w = mount(QuadrantQuickAdd, { attachTo: document.body, props: { priority: 'P1', projectId: 'current-list', label: '重要不紧急' } })
  try {
    const input = w.get('input')
    await input.setValue('连续输入任务'); input.element.focus()
    await w.get('form').trigger('submit'); input.element.blur()
    finish({ task: data.tasks[0]!, persisted }); await flushPromises()
    expect(document.activeElement).toBe(input.element)
    expect(input.element.value).toBe(persisted ? '' : '连续输入任务')
  } finally { w.unmount() }
})

it('象限保存期间切换到其他输入后，不抢回焦点', async () => {
  const data = useDataStore()
  let finish!: (result: Awaited<ReturnType<typeof data.addTask>>) => void
  vi.spyOn(data, 'addTask').mockReturnValue(new Promise(resolve => { finish = resolve }))
  const w = mount(QuadrantQuickAdd, { attachTo: document.body, props: { priority: 'P1', projectId: 'current-list', label: '重要不紧急' } })
  const nextInput = document.createElement('input'); document.body.append(nextInput)
  try {
    await w.get('input').setValue('连续输入任务')
    await w.get('form').trigger('submit'); nextInput.focus()
    finish({ task: data.tasks[0]!, persisted: true }); await flushPromises()
    expect(document.activeElement).toBe(nextInput)
  } finally { w.unmount(); nextInput.remove() }
})

it('非导航模式下本地草稿残留已删清单 ID 时自动重置，清单中途失效则拦截提交不产生未知清单', async () => {
  const data = useDataStore()
  const add = vi.spyOn(data, 'addTask').mockImplementation(async (payload, id) => ({
    task: { ...data.tasks[0]!, ...payload, id: id! },
    persisted: true,
  }))
  const draftKey = 'wao-quadrant-draft:undefined::current-list:P1'
  localStorage.setItem(draftKey, JSON.stringify({
    title: '草稿残留已删清单',
    id: 'stale-draft-1',
    saved: false,
    fields: { project: 'deleted-list-id', pr: 'P1', due: '', start: '', startAt: '', endAt: '', tags: '' },
  }))
  const w = mountAdd()
  try {
    expect(w.get<HTMLInputElement>('input').attributes('placeholder')).toBe('添加到「当前清单」，回车保存')
    expect(w.get<HTMLSelectElement>('[aria-label="所属清单"]').element.value).toBe('current-list')
    await w.get('form').trigger('submit'); await flushPromises()
    expect(add).toHaveBeenCalledWith(expect.objectContaining({ project: 'current-list', title: '草稿残留已删清单' }), 'stale-draft-1')
  } finally { w.unmount() }

  add.mockClear()
  const inboxDraftKey = 'wao-quadrant-draft:undefined:::P1'
  localStorage.setItem(inboxDraftKey, JSON.stringify({
    title: '无默认清单回落收集箱',
    id: 'stale-draft-2',
    saved: false,
    fields: { project: 'deleted-list-id', pr: 'P1', due: '', start: '', startAt: '', endAt: '', tags: '' },
  }))
  const inboxW = mount(QuadrantQuickAdd, { props: { priority: 'P1', projectId: '', label: '重要不紧急' } })
  try {
    expect(inboxW.get<HTMLSelectElement>('[aria-label="所属清单"]').element.value).toBe('')
    await inboxW.get('form').trigger('submit'); await flushPromises()
    expect(add).toHaveBeenCalledWith(expect.objectContaining({ project: '', title: '无默认清单回落收集箱' }), 'stale-draft-2')
  } finally { inboxW.unmount() }

  add.mockClear()
  const runtimeW = mountAdd()
  try {
    data.projects = data.projects.filter(p => p.id !== 'current-list')
    await runtimeW.get('input').setValue('中途失效清单')
    await runtimeW.get('form').trigger('submit'); await flushPromises()
    expect(add).not.toHaveBeenCalled()
    expect(runtimeW.get('[role="alert"]').text()).toContain('所选清单暂不可用')
  } finally { runtimeW.unmount() }
})
