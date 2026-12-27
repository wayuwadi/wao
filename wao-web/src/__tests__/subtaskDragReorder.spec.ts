import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import TaskQuadrantView from '@/components/task/TaskQuadrantView.vue'
import ProjectChecklistView from '@/components/task/ProjectChecklistView.vue'
import InlineSubtasks from '@/components/task/InlineSubtasks.vue'
import { SUBTASK_REORDER_DRAG_TYPE, computeReorderedSiblingIds } from '@/composables/subtaskDragReorder'
import { projectWorkItems, subItemKey } from '@/utils/projectWorkItems'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { seedDataStore } from './helpers/seedDataStore'
import { apiReorderChildTasks, apiReorderSubtasks } from '@/api/board'
import type { Task, TaskStep } from '@/types'

vi.mock('@/api/board', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/api/board')>(),
  apiPutTask: vi.fn(async (_id: string, task: import('@/types').Task) => JSON.parse(JSON.stringify(task))),
  apiReorderSubtasks: vi.fn(),
  apiReorderChildTasks: vi.fn(),
}))

function createMockDataTransfer() {
  const store = new Map<string, string>()
  return {
    effectAllowed: '',
    dropEffect: '',
    get types() { return [...store.keys()] },
    setData: vi.fn((type: string, value: string) => { store.set(type, value) }),
    getData: vi.fn((type: string) => store.get(type) ?? ''),
  }
}

describe('子任务同父级拖拽排序', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    setActivePinia(createPinia())
    useSessionStore().accept({
      accountId: 'subtask-drag-test',
      member: { id: 'wg', name: '娃哥', initial: '哥', role: '管理员', color: '#4358d6' },
      identities: [],
      createdAt: '',
    })
    const data = seedDataStore()
    const base = data.tasks[0]!
    data.tasks = [
      {
        ...base,
        id: 't1',
        title: '分润系统–REQ26110707',
        pr: 'P1',
        status: '待办',
        owner: 'wg',
        parentTaskId: null,
        subs: [
          { id: 's1', text: '1. 梳理分润规则字段', done: false, desc: '', images: [], parentId: null, pr: 'P2', createdAt: '2026-12-20T09:00:00+08:00' },
          { id: 's2', text: '2. 联调结算对账接口', done: false, desc: '', images: [], parentId: null, pr: 'P2', createdAt: '2026-12-20T09:05:00+08:00' },
          { id: 's3', text: '3. 灰度验证并核对账单', done: false, desc: '', images: [], parentId: null, pr: 'P2', createdAt: '2026-12-20T09:10:00+08:00' },
        ],
      },
      {
        ...base,
        id: 't2',
        title: '另一父任务',
        pr: 'P1',
        status: '待办',
        owner: 'wg',
        parentTaskId: null,
        subs: [
          { id: 'other1', text: '外部子任务A', done: false, desc: '', images: [], parentId: null, pr: 'P2', createdAt: '2026-12-20T09:00:00+08:00' },
          { id: 'other2', text: '外部子任务B', done: false, desc: '', images: [], parentId: null, pr: 'P2', createdAt: '2026-12-20T09:01:00+08:00' },
        ],
      },
    ]
    data.apiLive = true
    vi.mocked(apiReorderSubtasks).mockReset()
    vi.mocked(apiReorderChildTasks).mockReset()
    vi.mocked(apiReorderSubtasks).mockImplementation(async (taskId, orderedIds) => {
      const task: Task = JSON.parse(JSON.stringify(data.taskById(taskId)!))
      const byId = new Map<string, TaskStep>(
        task.subs
          .filter((s): s is TaskStep & { id: string } => typeof s.id === 'string')
          .map(s => [s.id, s]),
      )
      task.subs = orderedIds.map((id, idx) => {
        const existing = byId.get(id)
        if (!existing) throw new Error(`Unknown subtask id: ${id}`)
        return { ...existing, sortOrder: idx }
      })
      return task
    })
    vi.mocked(apiReorderChildTasks).mockImplementation(async (parentId, orderedIds) => {
      return orderedIds.map((id, idx) => ({ ...JSON.parse(JSON.stringify(data.taskById(id)!)), parentTaskId: parentId, sortOrder: idx }))
    })
  })

  it('纯计算函数正确重排并在顺序未变时返回 null', () => {
    expect(computeReorderedSiblingIds(['s1', 's2', 's3'], 's3', 's1', false)).toEqual(['s3', 's1', 's2'])
    expect(computeReorderedSiblingIds(['s1', 's2', 's3'], 's1', 's3', true)).toEqual(['s2', 's3', 's1'])
    expect(computeReorderedSiblingIds(['s1', 's2', 's3'], 's1', 's2', false)).toBeNull()
    expect(computeReorderedSiblingIds(['s1', 's2', 's3'], 's2', 's1', true)).toBeNull()
  })

  it('四象限子任务拖拽：乐观更新、隔离父任务拖拽、阻断跨父级与跨象限、WKWebView 写入 text/plain', async () => {
    const data = useDataStore()
    const proj = projectWorkItems(data.tasks)
    const wrapper = mount(TaskQuadrantView, {
      props: { tasks: proj.items, contextTasks: proj.items, itemRefs: proj.refs, selectedIds: [], showDone: false },
    })
    try {
      const k1 = subItemKey('t1', 's1')
      const k3 = subItemKey('t1', 's3')
      const kOther = subItemKey('t2', 'other1')
      const row3 = wrapper.get(`[id="quadrant-item-${k3}"]`)
      const row1 = wrapper.get(`[id="quadrant-item-${k1}"]`)
      const rowOther = wrapper.get(`[id="quadrant-item-${kOther}"]`)

      expect(row3.attributes('draggable')).toBe('true')
      expect(row3.find('.subtask-drag-handle').exists()).toBe(true)

      const dt = createMockDataTransfer()
      await row3.trigger('dragstart', { dataTransfer: dt })
      // WKWebView 兼容：必写 text/plain 与专属 MIME
      expect(dt.setData).toHaveBeenCalledWith('text/plain', k3)
      expect(dt.setData).toHaveBeenCalledWith(SUBTASK_REORDER_DRAG_TYPE, expect.stringContaining('"subId":"s3"'))

      // 拖到另一象限不会高亮象限 drop-target，也不会改动父任务优先级
      const p0Section = wrapper.findAll('.quadrant')[0]!
      await p0Section.trigger('dragover', { dataTransfer: dt })
      expect(p0Section.classes()).not.toContain('drop-target')

      // 拖到其他父任务的子任务上：不显示插入线
      await rowOther.trigger('dragover', { dataTransfer: dt, clientY: 0 })
      expect(rowOther.classes()).not.toContain('sub-order-before')
      expect(rowOther.classes()).not.toContain('sub-order-after')

      // 拖到同父级 s1 上半区：显示插入线并完成持久化重排
      vi.spyOn(row1.element, 'getBoundingClientRect').mockReturnValue({ top: 100, height: 32, bottom: 132, left: 0, right: 300, width: 300, x: 0, y: 100, toJSON: () => ({}) })
      await row1.trigger('dragover', { dataTransfer: dt, clientY: 104 })
      expect(row1.classes()).toContain('sub-order-before')
      await row1.trigger('drop', { dataTransfer: dt, clientY: 104 })
      await flushPromises()

      expect(apiReorderSubtasks).toHaveBeenCalledWith('t1', ['s3', 's1', 's2'], null)
      expect(data.taskById('t1')!.subs.map(s => s.id)).toEqual(['s3', 's1', 's2'])
      expect(data.taskById('t1')!.pr).toBe('P1')
    } finally {
      wrapper.unmount()
    }
  })

  it('接口失败时乐观更新自动回滚至原顺序', async () => {
    const data = useDataStore()
    vi.mocked(apiReorderSubtasks).mockRejectedValueOnce(new Error('网络超时'))
    const ok = await data.reorderSubtasks('t1', ['s3', 's1', 's2'], null)
    expect(ok).toBe(false)
    expect(data.taskById('t1')!.subs.map(s => s.id)).toEqual(['s1', 's2', 's3'])
  })

  it('四象限子任务交互控件（完成勾选、+、更多、点击标题）不被拖拽误伤', async () => {
    const data = useDataStore()
    const proj = projectWorkItems(data.tasks)
    const wrapper = mount(TaskQuadrantView, {
      props: { tasks: proj.items, contextTasks: proj.items, itemRefs: proj.refs, selectedIds: [], showDone: false },
    })
    try {
      const k1 = subItemKey('t1', 's1')
      const row1 = wrapper.get(`[id="quadrant-item-${k1}"]`)

      // 在完成按钮上发起 dragstart 应被忽略，不触发排序
      const dt = createMockDataTransfer()
      await row1.get('.quadrant-complete').trigger('dragstart', { dataTransfer: dt })
      expect(dt.setData).not.toHaveBeenCalled()

      // 点击子任务标题正常打开详情面板
      await row1.get('.quadrant-title').trigger('click')
      expect(wrapper.find('.quadrant-detail').exists()).toBe(true)
      expect(wrapper.get<HTMLTextAreaElement>('.detail-title-input').element.value).toBe('1. 梳理分润规则字段')

      // 点击勾选框正常切换完成态
      await row1.get('.quadrant-complete').trigger('click')
      expect(data.subById('t1', 's1')?.done).toBe(true)
    } finally {
      wrapper.unmount()
    }
  })

  it('详情面板（ProjectChecklistView 右侧直属子任务）支持拖拽排序并与后端同步', async () => {
    const data = useDataStore()
    const proj = projectWorkItems(data.tasks)
    const wrapper = mount(ProjectChecklistView, {
      props: {
        detailId: 't1',
        items: proj.items,
        contextItems: proj.items,
        itemRefs: proj.refs,
        showDone: false,
        collapsed: [],
        query: '',
      },
    })
    try {
      const rows = wrapper.findAll('.detail-subtask')
      expect(rows).toHaveLength(3)
      expect(rows[0]!.find('.subtask-drag-handle').exists()).toBe(true)
      const dt = createMockDataTransfer()
      await rows[2]!.trigger('dragstart', { dataTransfer: dt })
      vi.spyOn(rows[0]!.element, 'getBoundingClientRect').mockReturnValue({ top: 100, height: 32, bottom: 132, left: 0, right: 300, width: 300, x: 0, y: 100, toJSON: () => ({}) })
      await rows[0]!.trigger('dragover', { dataTransfer: dt, clientY: 105 })
      expect(rows[0]!.classes()).toContain('sub-order-before')
      await rows[0]!.trigger('drop', { dataTransfer: dt, clientY: 105 })
      await flushPromises()
      expect(apiReorderSubtasks).toHaveBeenCalledWith('t1', ['s3', 's1', 's2'], null)
      expect(data.taskById('t1')!.subs.map(s => s.id)).toEqual(['s3', 's1', 's2'])
    } finally {
      wrapper.unmount()
    }
  })

  it('InlineSubtasks 拖拽写入 text/plain 且通过持久化接口保存，失败自动回滚', async () => {
    const data = useDataStore()
    const wrapper = mount(InlineSubtasks, { props: { taskId: 't1' } })
    try {
      const rows = wrapper.findAll('.inline-sub')
      const dt = createMockDataTransfer()
      await rows[2]!.trigger('dragstart', { dataTransfer: dt })
      expect(dt.setData).toHaveBeenCalledWith('text/plain', 's3')
      vi.mocked(apiReorderSubtasks).mockRejectedValueOnce(new Error('服务繁忙'))
      vi.spyOn(rows[0]!.element, 'getBoundingClientRect').mockReturnValue({ top: 100, height: 32, bottom: 132, left: 0, right: 300, width: 300, x: 0, y: 100, toJSON: () => ({}) })
      await rows[0]!.trigger('drop', { dataTransfer: dt, clientY: 104 })
      await flushPromises()
      expect(data.taskById('t1')!.subs.map(s => s.id)).toEqual(['s1', 's2', 's3'])
      expect(wrapper.text()).toContain('子任务排序保存失败')
    } finally {
      wrapper.unmount()
    }
  })

  it('独立子任务（parentTaskId）乐观排序与失败回滚', async () => {
    const data = useDataStore()
    const base = data.tasks[0]!
    data.tasks.push(
      { ...base, id: 'c1', title: '子项一', parentTaskId: 't1', subs: [] },
      { ...base, id: 'c2', title: '子项二', parentTaskId: 't1', subs: [] },
    )
    const ok = await data.reorderChildTasks('t1', ['c2', 'c1'])
    expect(ok).toBe(true)
    expect(apiReorderChildTasks).toHaveBeenCalledWith('t1', ['c2', 'c1'])
    expect(data.taskById('c2')!.sortOrder).toBe(0)
    expect(data.taskById('c1')!.sortOrder).toBe(1)

    vi.mocked(apiReorderChildTasks).mockRejectedValueOnce(new Error('失败'))
    const failed = await data.reorderChildTasks('t1', ['c1', 'c2'])
    expect(failed).toBe(false)
    expect(data.taskById('c2')!.sortOrder).toBe(0)
    expect(data.taskById('c1')!.sortOrder).toBe(1)
  })

  it('WKWebView 防回归：拖拽相关组件和 composable 中严禁出现 mousedown.prevent', () => {
    const files = [
      'src/composables/subtaskDragReorder.ts',
      'src/components/task/TaskQuadrantView.vue',
      'src/components/task/ProjectChecklistView.vue',
      'src/components/task/InlineSubtasks.vue',
    ]
    for (const rel of files) {
      const content = readFileSync(resolve(process.cwd(), rel), 'utf8')
      expect(content, `${rel} 不得使用 @mousedown.prevent`).not.toContain('@mousedown.prevent')
      expect(content, `${rel} 不得在 mousedown 中 preventDefault`).not.toMatch(/onMousedown[\s\S]{0,80}preventDefault/)
    }
  })
})
