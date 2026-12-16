import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import TodoView from '@/views/TodoView.vue'
import { fetchTaskLabels, saveTaskLabels, type TaskLabels } from '@/api/taskLabels'
import { useSessionStore } from '@/stores/session'
import { useTaskLabelsStore } from '@/stores/taskLabels'
import { useDataStore } from '@/stores/data'
import { seedDataStore } from './helpers/seedDataStore'

vi.mock('vue-router', () => ({ useRoute: () => ({ query: {} }), useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/api/taskLabels', () => ({ fetchTaskLabels: vi.fn(), saveTaskLabels: vi.fn() }))
vi.mock('@/api/favorites', async original => ({
  ...await original<typeof import('@/api/favorites')>(),
  fetchPreference: vi.fn(async () => ''), savePreference: vi.fn(async () => {}),
}))
vi.mock('@/api/smartListVisibility', () => ({ fetchSmartListVisibility: vi.fn(async () => ({})) }))
enableAutoUnmount(afterEach)

const parent = { taskId: 'parent', subId: '', revision: 2, tags: ['路线', '周末'] }
const child = { taskId: 'parent', subId: 'child', revision: 1, tags: ['路线'] }
const other = { taskId: 'parent', subId: 'other', revision: 4, tags: ['路线'] }
const row = '.nav-tags [data-scope="tag:路线"]'
const form = '#todo-tag-form'
const input = form + ' input'
const submit = 'button[form=todo-tag-form]'

beforeEach(() => {
  vi.clearAllMocks()
  sessionStorage.clear()
  localStorage.clear()
  setActivePinia(createPinia())
  useSessionStore().accept({
    accountId: 'test', member: { id: 'me', name: '成员', initial: '测', role: '', color: '' },
    identities: [], createdAt: '',
  })
  const data = seedDataStore()
  data.apiLive = false
  data.taskLoadState = 'loaded'
  data.tasks = [{
    ...data.tasks[0]!, id: 'parent', title: '沿河散步', owner: 'me', status: '待办',
    subs: [{ id: 'child', text: '选择地点', done: true }, { id: 'other', text: '预订', done: false, owner: 'peer' }],
  }]
  vi.mocked(fetchTaskLabels).mockResolvedValue([parent, child, other])
  vi.mocked(saveTaskLabels).mockImplementation(async v => ({ ...v, revision: v.revision + 1 }))
})

async function open(w: VueWrapper, action = '重命名标签') {
  await w.get(row).trigger('contextmenu')
  await w.get('[role=menuitem][aria-label="' + action + '"]').trigger('click')
  await flushPromises()
}
async function workspace(select = true) {
  const w = mount(TodoView, { global: { stubs: {
    Teleport: true, ProjectChecklistView: true, TaskNlQueueMenu: true, TodoFolderNavigation: true,
  } } })
  await flushPromises()
  if (select) await w.get(row).trigger('click')
  return w
}

describe('待办目录标签', () => {
  it('合并同名标签并定位新名称，包含自己的已完成子项，跳过指派给他人的子项', async () => {
    const w = await workspace()
    await open(w)
    expect(w.get(form).text()).toContain('2 项')
    expect(w.get(submit).attributes('disabled')).toBeDefined()
    await w.get(input).setValue(' 周末 ')
    expect(w.get(submit).text()).toBe('合并标签')
    await w.get(form).trigger('submit')
    await flushPromises()
    expect(vi.mocked(saveTaskLabels).mock.calls.map(([v]) => v)).toEqual([
      { ...parent, tags: ['周末'] }, { ...child, tags: ['周末'] },
    ])
    expect(w.get('.task-navigation .active').text()).toBe('周末')
    expect(w.find(row).exists()).toBe(false)
  })

  it('删除前可以取消，确认后只移除指定标签并返回所有', async () => {
    const w = await workspace()
    const before = JSON.stringify(useDataStore().tasks)
    await open(w, '删除标签')
    await w.get('.tag-actions button').trigger('click')
    expect(saveTaskLabels).not.toHaveBeenCalled()
    await open(w, '删除标签')
    await w.get(form).trigger('submit')
    await flushPromises()
    expect(useTaskLabelsStore().get('parent').tags).toEqual(['周末'])
    expect(useTaskLabelsStore().get('parent', 'child').tags).toEqual([])
    expect(useTaskLabelsStore().get('parent', 'other')).toEqual(other)
    expect(JSON.stringify(useDataStore().tasks)).toBe(before)
    expect(w.get('.task-navigation .active').text()).toBe('所有')
  })

  it('未选中的标签改名不切换当前清单，保护草稿与输入法，拒绝无效名称', async () => {
    const w = await workspace(false)
    await open(w)
    for (const name of [' ', '路线 ', '周末，集合']) {
      await w.get(input).setValue(name)
      await w.get(form).trigger('submit')
      expect(saveTaskLabels).not.toHaveBeenCalled()
    }
    await w.get(input).trigger('compositionstart')
    await w.get(input).setValue('河岸')
    await w.get(form).trigger('submit')
    expect(saveTaskLabels).not.toHaveBeenCalled()
    await w.get(input).trigger('compositionend')
    await w.get('[aria-label="关闭重命名标签"]').trigger('click')
    await open(w)
    expect(w.get<HTMLInputElement>(input).element.value).toBe('河岸')
    await w.get(form).trigger('submit')
    await flushPromises()
    expect(w.get('.task-navigation .active').text()).toBe('所有')
    expect(w.get('[data-scope="tag:河岸"]').text()).toBe('河岸')
  })

  it('部分成功后锁定新名称，重试只提交剩余项', async () => {
    vi.mocked(saveTaskLabels).mockResolvedValueOnce({ ...parent, tags: ['新名称', '周末'], revision: 3 })
      .mockRejectedValueOnce(new Error('断网'))
    const w = await workspace()
    await open(w)
    await w.get(input).setValue('新名称')
    await w.get(form).trigger('submit')
    await flushPromises()
    expect(w.get(form).text()).toContain('已保存 1 项，剩余 1 项')
    expect(w.get(input).attributes('disabled')).toBeDefined()
    await w.get(form).trigger('submit')
    await flushPromises()
    expect(vi.mocked(saveTaskLabels).mock.calls.map(([v]) => v.subId)).toEqual(['', 'child', 'child'])
    expect(w.get('.task-navigation .active').text()).toBe('新名称')
  })

  it('冲突需要重新读取并再确认，保留其他窗口新增的标签，跳过已移除项', async () => {
    const w = await workspace()
    await open(w, '删除标签')
    vi.mocked(saveTaskLabels).mockRejectedValueOnce({ response: { status: 409 } })
    await w.get(form).trigger('submit')
    await flushPromises()
    expect(w.get(form).text()).toContain('重新读取')
    vi.mocked(fetchTaskLabels).mockResolvedValueOnce([
      { ...parent, revision: 3, tags: ['路线', '周末', '新增'] }, { ...child, revision: 2, tags: [] },
    ])
    await w.get('.tag-actions button:last-child').trigger('click')
    await flushPromises()
    expect(saveTaskLabels).toHaveBeenCalledTimes(1)
    await w.get(form).trigger('submit')
    await flushPromises()
    expect(saveTaskLabels).toHaveBeenCalledTimes(2)
    expect(saveTaskLabels).toHaveBeenLastCalledWith({ ...parent, revision: 3, tags: ['周末', '新增'] })
  })

  it('切换账号停止后续写入并忽略旧响应', async () => {
    const w = await workspace()
    await open(w, '删除标签')
    let resolve!: (value: TaskLabels) => void
    vi.mocked(saveTaskLabels).mockImplementationOnce(() => new Promise(done => { resolve = done }))
    await w.get(form).trigger('submit')
    vi.mocked(fetchTaskLabels).mockResolvedValue([])
    useSessionStore().accept({
      accountId: 'next', member: { id: 'peer', name: '另一位', initial: '另', role: '', color: '' },
      identities: [], createdAt: '',
    })
    resolve({ ...parent, revision: 3, tags: ['周末'] })
    await flushPromises()
    expect(saveTaskLabels).toHaveBeenCalledTimes(1)
    expect(w.find(form).exists()).toBe(false)
    expect(useTaskLabelsStore().rows).toEqual({})
  })
})
