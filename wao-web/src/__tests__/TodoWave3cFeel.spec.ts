import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import TodoView from '@/views/TodoView.vue'
import QuadrantQuickAdd from '@/components/task/QuadrantQuickAdd.vue'
import TaskBatchActions from '@/components/task/TaskBatchActions.vue'
import TaskQuadrantView from '@/components/task/TaskQuadrantView.vue'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { BATCH_UNDO_BAR_MS, useTodoUndoStore } from '@/stores/todoUndo'
import { projectWorkItems } from '@/utils/projectWorkItems'
import { clearToasts, useToastHost } from '@/composables/toast'
import { seedDataStore } from './helpers/seedDataStore'

const testRoute = vi.hoisted(() => ({ query: {} as Record<string, string> }))
vi.mock('vue-router', () => ({ useRoute: () => testRoute, useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/api/taskLabels', () => ({ fetchTaskLabels: vi.fn(async () => []), saveTaskLabels: vi.fn(async (v) => ({ ...v, revision: v.revision + 1 })) }))
vi.mock('@/api/favorites', async (original) => ({ ...await original<typeof import('@/api/favorites')>(), fetchPreference: vi.fn(async () => ''), savePreference: vi.fn(async () => {}) }))
vi.mock('@/api/smartListVisibility', () => ({ fetchSmartListVisibility: vi.fn(async () => ({})), saveSmartListVisibility: vi.fn(async () => {}) }))
vi.mock('@/api/taskTime', () => ({ fetchTaskTime: vi.fn(async () => ({ nextTaskId: null })) }))

const stubs = { Teleport: true, MarkdownEditor: true, TaskDocuments: true }

describe('Wave 3C · PC 端 TODO 拉齐 iOS 嘀嗒清单手感', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    vi.clearAllMocks()
    clearToasts()
    testRoute.query = {}
    localStorage.clear()
    sessionStorage.clear()
    setActivePinia(createPinia())
    useSessionStore().accept({
      accountId: 'wave3c-test',
      member: { id: 'wg', name: '娃哥', initial: '哥', role: '管理员', color: '#4358D6' },
      identities: [],
      createdAt: '',
    })
    const data = seedDataStore()
    data.today = '2026-12-30'
    data.taskLoadState = 'loaded'
    data.apiLive = false
  })

  afterEach(() => {
    vi.useRealTimers()
    document.body.innerHTML = ''
  })

  it('AC-1：主快添栏与四象限快添栏实时浮出 NLP 胶囊，支持单击 × 撤销并自动写入 due / pr', async () => {
    const data = useDataStore()
    const add = vi.spyOn(data, 'addTask').mockImplementation(async (payload, id) => {
      const task = { ...data.tasks[0]!, ...payload, id: id!, subs: [] }
      data.tasks.push(task)
      return { task, persisted: true }
    })

    const w = mount(TodoView, { global: { stubs } })
    try {
      await flushPromises()
      const input = w.get<HTMLInputElement>('input[aria-label="添加任务"]')
      await input.setValue('明天下午 3 点交周报 P1')
      await nextTick()
      expect(w.get('.nlp-chip-date').text()).toContain('明天')
      expect(w.get('.nlp-chip-priority').text()).toContain('P1')

      // 撤销优先级后 P1 保留在标题中，日期仍生效
      await w.get('[aria-label="撤销识别优先级 P1"]').trigger('click')
      expect(w.find('.nlp-chip-priority').exists()).toBe(false)
      expect(w.find('.nlp-chip-date').exists()).toBe(true)

      await w.get('form.quick-add').trigger('submit')
      await flushPromises()
      expect(add).toHaveBeenCalledWith(
        expect.objectContaining({
          title: '下午 3 点交周报 P1',
          due: '2026-12-31',
          pr: 'P2',
        }),
        expect.any(String),
      )
    } finally {
      w.unmount()
    }

    // 四象限快添栏同样支持 NLP 胶囊与回车自动落袋
    const q = mount(QuadrantQuickAdd, {
      props: { priority: 'P2', projectId: '', label: '不重要紧急' },
    })
    try {
      await q.get('input').setValue('后天交设计稿 紧急')
      await nextTick()
      expect(q.get('.nlp-chip-date').text()).toContain('后天')
      expect(q.get('.nlp-chip-priority').text()).toContain('P0')
      await q.get('form').trigger('submit')
      await flushPromises()
      expect(add).toHaveBeenLastCalledWith(
        expect.objectContaining({
          title: '交设计稿',
          due: '2027-01-01',
          pr: 'P0',
        }),
        expect.any(String),
      )
    } finally {
      q.unmount()
    }
  })

  it('AC-2：「已过期」分组头 ≤10 条一键免弹窗顺延到今天，并支持 4 秒 TodoUndoBar 撤回恢复原 due', async () => {
    const data = useDataStore()
    vi.spyOn(data, 'flushTask').mockResolvedValue()
    const undo = useTodoUndoStore()
    const base = data.tasks[0]!
    data.tasks = [
      { ...base, id: 'ov1', title: '逾期任务一', owner: 'wg', status: '待办', due: '2026-12-27', subs: [] },
      { ...base, id: 'ov2', title: '逾期任务二', owner: 'wg', status: '待办', due: '2026-12-28', subs: [] },
      { ...base, id: 'td1', title: '今日任务', owner: 'wg', status: '待办', due: '2026-12-30', subs: [] },
    ]
    testRoute.query = { scope: 'today' }
    const w = mount(TodoView, { global: { stubs } })
    try {
      await flushPromises()
      const btn = w.get('.reschedule-button')
      expect(btn.text()).toContain('顺延到今天')
      await btn.trigger('click')
      await flushPromises()

      // 免弹窗直接顺延至今天
      expect(w.find('.reschedule-content').exists()).toBe(false)
      expect(data.taskById('ov1')!.due).toBe('2026-12-30')
      expect(data.taskById('ov2')!.due).toBe('2026-12-30')
      expect(undo.top).toMatchObject({ kind: 'batch', batchAction: 'reschedule', durationMs: BATCH_UNDO_BAR_MS })

      // 点击撤回恢复每条原 due 日期
      await undo.undo()
      expect(data.taskById('ov1')!.due).toBe('2026-12-27')
      expect(data.taskById('ov2')!.due).toBe('2026-12-28')

      // 超过 10 条保留弹窗确认
      data.tasks = Array.from({ length: 11 }, (_, idx) => ({
        ...base,
        id: `many-${idx}`,
        title: `批量逾期 ${idx}`,
        owner: 'wg',
        status: '待办' as const,
        due: '2026-12-26',
        subs: [],
      }))
      await flushPromises()
      await w.get('.reschedule-button').trigger('click')
      await flushPromises()
      expect(w.find('.reschedule-content').exists()).toBe(true)
    } finally {
      w.unmount()
    }
  })

  it('AC-3：批量完成与批量改期接入 4 秒撤回，且列表支持 Shift+Click 区间连选与 Esc 退出多选', async () => {
    const data = useDataStore()
    vi.spyOn(data, 'flushTask').mockResolvedValue()
    const undo = useTodoUndoStore()
    const base = data.tasks[0]!
    data.tasks = [
      { ...base, id: 't1', title: '任务一', owner: 'wg', status: '待办', due: '2026-12-30', subs: [] },
      { ...base, id: 't2', title: '任务二', owner: 'wg', status: '进行中', due: '2026-12-31', subs: [] },
      { ...base, id: 't3', title: '任务三', owner: 'wg', status: '待办', due: '2027-01-01', subs: [] },
    ]
    const w = mount(TodoView, { global: { stubs } })
    try {
      await flushPromises()
      // 打开批量选择模式
      await w.get('.task-navigation .active').trigger('contextmenu')
      await w.get('[aria-label="批量选择"]').trigger('click')
      await flushPromises()
      expect(w.find('#todo-batch-toolbar').exists()).toBe(true)

      // 点击第 1 项，再 Shift+Click 第 3 项实现区间连选
      const checkboxes = w.findAll<HTMLInputElement>('.checklist-check-slot input[type="checkbox"]')
      await checkboxes[0]!.trigger('click')
      await checkboxes[2]!.trigger('click', { shiftKey: true })
      await nextTick()
      expect(w.get('.batch-count').text()).toBe('已选 3 项')

      // Esc 退出批量选择
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      await nextTick()
      expect(w.find('#todo-batch-toolbar').exists()).toBe(false)
    } finally {
      w.unmount()
    }

    // 批量完成与批量改期均进入 4 秒撤回栈，可一键撤回
    const projection = projectWorkItems(data.tasks)
    const batch = mount(TaskBatchActions, {
      props: { selectedIds: ['t1', 't2'], items: projection.items, itemRefs: projection.refs },
      global: { stubs },
    })
    try {
      await batch.findAll('button').find(b => b.text() === '修改日期')!.trigger('click')
      await batch.get('[aria-label="批量截止日期"]').setValue('2027-01-02')
      await batch.get('form').trigger('submit')
      await flushPromises()
      expect(data.taskById('t1')!.due).toBe('2027-01-02')
      expect(data.taskById('t2')!.due).toBe('2027-01-02')
      expect(useToastHost().items).toHaveLength(0)
      expect(undo.top).toMatchObject({
        kind: 'batch',
        batchAction: 'reschedule',
        title: '已将 2 项任务改期至 2027年1月2日',
        durationMs: BATCH_UNDO_BAR_MS,
      })
      await undo.undo()
      expect(data.taskById('t1')!.due).toBe('2026-12-30')
      expect(data.taskById('t2')!.due).toBe('2026-12-31')
      clearToasts()

      await batch.setProps({ selectedIds: ['t1', 't2'] })
      await batch.findAll('button').find(b => b.text() === '完成任务')!.trigger('click')
      await batch.get('form').trigger('submit')
      await flushPromises()
      expect(data.taskById('t1')!.status).toBe('已完成')
      expect(data.taskById('t2')!.status).toBe('已完成')
      expect(useToastHost().items).toHaveLength(0)
      expect(undo.entries).toHaveLength(1)
      expect(undo.top).toMatchObject({ kind: 'batch', batchAction: 'complete', durationMs: BATCH_UNDO_BAR_MS })

      await undo.undo()
      expect(data.taskById('t1')!.status).toBe('待办')
      expect(data.taskById('t2')!.status).toBe('进行中')

      // 4 秒自动收起
      vi.useFakeTimers()
      await batch.setProps({ selectedIds: ['t3'] })
      await batch.findAll('button').find(b => b.text() === '完成任务')!.trigger('click')
      await batch.get('form').trigger('submit')
      await flushPromises()
      expect(undo.entries).toHaveLength(1)
      vi.advanceTimersByTime(BATCH_UNDO_BAR_MS + 10)
      expect(undo.entries).toHaveLength(0)
    } finally {
      batch.unmount()
    }
  })

  it('AC-4：四象限跨格拖拽悬停展示「松手移至《象限名》」提示，落位后给出轻提示 toast', async () => {
    const data = useDataStore()
    vi.spyOn(data, 'flushTask').mockResolvedValue()
    const base = data.tasks[0]!
    data.tasks = [
      { ...base, id: 'q1', title: '待提优任务', owner: 'wg', pr: 'P2', status: '待办', subs: [] },
    ]
    const w = mount(TaskQuadrantView, {
      props: { tasks: data.tasks, selectedIds: [], showDone: false },
      global: { stubs },
    })
    try {
      const card = w.get('#quadrant-item-q1')
      const p0Section = w.findAll('.quadrant')[0]!
      const dt = { setData: vi.fn(), getData: vi.fn(() => ''), types: ['text/plain'], effectAllowed: '' }
      await card.trigger('dragstart', { dataTransfer: dt })
      await p0Section.trigger('dragover', { dataTransfer: dt })
      await nextTick()
      expect(p0Section.classes()).toContain('drop-target')
      expect(p0Section.classes()).toContain('cross-drop-target')
      expect(p0Section.get('.quadrant-drop-hint').text()).toContain('松手移至《重要紧急》')

      await p0Section.trigger('drop', { dataTransfer: dt })
      await flushPromises()
      expect(data.taskById('q1')!.pr).toBe('P0')
      expect(w.find('.quadrant-drop-hint').exists()).toBe(false)
      expect(useToastHost().items.some(item => item.text.includes('已移至《重要紧急》'))).toBe(true)
    } finally {
      w.unmount()
    }
  })
})
