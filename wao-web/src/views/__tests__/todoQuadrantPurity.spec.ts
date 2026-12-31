import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import TodoView from '@/views/TodoView.vue'
import TaskQuadrantView from '@/components/task/TaskQuadrantView.vue'
import TaskBatchActions from '@/components/task/TaskBatchActions.vue'
import QuadrantQuickAdd from '@/components/task/QuadrantQuickAdd.vue'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { projectWorkItems } from '@/utils/projectWorkItems'
import { seedDataStore } from '@/__tests__/helpers/seedDataStore'

const testRoute = vi.hoisted(() => ({ query: {} as Record<string, string> }))
vi.mock('vue-router', () => ({ useRoute: () => testRoute, useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/api/taskLabels', () => ({
  fetchTaskLabels: vi.fn(async () => []),
  saveTaskLabels: vi.fn(async (v) => ({ ...v, revision: v.revision + 1 })),
}))
vi.mock('@/api/favorites', async (original) => ({
  ...(await original<typeof import('@/api/favorites')>()),
  fetchPreference: vi.fn(async () => ''),
  savePreference: vi.fn(async () => {}),
}))
vi.mock('@/api/smartListVisibility', () => ({
  fetchSmartListVisibility: vi.fn(async () => ({})),
  saveSmartListVisibility: vi.fn(async () => {}),
}))
vi.mock('@/api/taskTime', () => ({ fetchTaskTime: vi.fn(async () => ({ nextTaskId: null })) }))

const TARGET_FILES = [
  'views/TodoView.vue',
  'components/task/TaskQuadrantView.vue',
  'components/task/TaskBatchActions.vue',
  'components/task/QuadrantQuickAdd.vue',
] as const

const readSource = (rel: string) => readFileSync(resolve(__dirname, '../..', rel), 'utf8')
const wrappers: VueWrapper[] = []
const stubs = { Teleport: true, MarkdownEditor: true, TaskDocuments: true }

beforeEach(() => {
  vi.clearAllMocks()
  testRoute.query = {}
  localStorage.clear()
  sessionStorage.clear()
  setActivePinia(createPinia())
  useSessionStore().accept({
    accountId: 'e82-purity',
    member: { id: 'wg', name: '林岚', initial: '林', role: '管理员', color: '#4358D6' },
    identities: [],
    createdAt: '2026-12-31T00:00:00+08:00',
  })
  const data = seedDataStore()
  data.today = '2026-12-31'
  data.taskLoadState = 'loaded'
  data.apiLive = false
})

afterEach(() => {
  for (const w of wrappers.splice(0)) w.unmount()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('E82 待办主视图、四象限、批量操作条与快捷添加纯净减噪门禁', () => {
  it('静态守卫：4 个目标文件清零 backdrop-filter、will-change、无限动画与冗余彩块', () => {
    for (const rel of TARGET_FILES) {
      const src = readSource(rel)
      expect(src, `${rel} 严禁 backdrop-filter`).not.toMatch(/backdrop-filter/i)
      expect(src, `${rel} 严禁 will-change`).not.toMatch(/will-change\s*:/i)
      expect(src, `${rel} 严禁无限循环动画`).not.toMatch(/animation\s*:[^;]*\binfinite\b/i)
      expect(src, `${rel} 严禁 @keyframes 动画`).not.toMatch(/@keyframes\b/i)
    }

    const quadrantSrc = readSource('components/task/TaskQuadrantView.vue')
    expect(quadrantSrc).not.toContain('任务可出现在多个象限')
    expect(quadrantSrc).toContain('background: var(--wao-bg-card); border-bottom: 1px solid var(--wao-divider);')
    expect(quadrantSrc).toContain('color: var(--wao-text);')
    expect(quadrantSrc).not.toMatch(/\.quadrant-empty\s*>\s*i\b/)

    const batchSrc = readSource('components/task/TaskBatchActions.vue')
    expect(batchSrc).not.toContain('筛选和四象限已同步')
    expect(batchSrc).toContain('batch-delete-btn')
    expect(batchSrc).toContain('onBeforeUnmount')
    expect(batchSrc).toContain("window.removeEventListener('keydown', onBatchEscape)")

    const quickAddSrc = readSource('components/task/QuadrantQuickAdd.vue')
    expect(quickAddSrc).toContain('onBeforeUnmount')
    expect(quickAddSrc).toContain("document.removeEventListener('click', outsideClick, true)")
    expect(quickAddSrc).not.toContain('ri-loader-4-line spin')
  })

  it('TaskQuadrantView：语义圆点+中性标题+计数、空象限单行留白，且快捷添加回车提交与 Esc 取消正常', async () => {
    const data = useDataStore()
    const addSpy = vi.spyOn(data, 'addTask').mockImplementation(async (payload, id) => {
      const task = { ...data.tasks[0]!, ...payload, id: id!, subs: [] }
      data.tasks.push(task)
      return { task, persisted: true }
    })
    const base = data.tasks[0]!
    data.tasks = [
      { ...base, id: 'q-p0', title: '确认线上发布清单', owner: 'wg', pr: 'P0', status: '待办', due: '2026-12-31', subs: [] },
      { ...base, id: 'q-p1', title: '整理下周产品评审', owner: 'wg', pr: 'P1', status: '进行中', due: '2027-01-02', subs: [] },
    ]

    const w = mount(TaskQuadrantView, {
      attachTo: document.body,
      props: { tasks: data.tasks, selectedIds: [], showDone: false },
      global: { stubs },
    })
    wrappers.push(w)

    const quadrants = w.findAll('.quadrant')
    expect(quadrants).toHaveLength(4)
    expect(quadrants[0]!.find('.quadrant-dot').exists()).toBe(true)
    expect(quadrants[0]!.get('h2').text()).toBe('重要紧急')
    expect(quadrants[0]!.get('.quadrant-count').text()).toBe('1')

    // 空象限保持简洁 1 行留白提示，无大号装饰图标
    const emptyQuadrant = quadrants[2]!.get('.quadrant-empty')
    expect(emptyQuadrant.text()).toBe('暂无未完成任务')
    expect(emptyQuadrant.find('i').exists()).toBe(false)

    // 点击象限新建按钮打开紧凑单行快捷添加，回车提交，Esc 取消
    await quadrants[0]!.get('[aria-label="在重要紧急新建任务"]').trigger('click')
    const quickInput = w.get<HTMLInputElement>('.quadrant-quick-add input')
    await quickInput.setValue('补齐回归校验')
    await quickInput.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(addSpy).toHaveBeenCalledWith(expect.objectContaining({ title: '补齐回归校验', pr: 'P0' }), expect.any(String))
    expect(quickInput.element.value).toBe('')

    await quickInput.trigger('keydown', { key: 'Escape' })
    await nextTick()
    expect(w.find('.quadrant-quick-add').exists()).toBe(false)
  })

  it('TaskBatchActions：仅保留单个品牌蓝主按钮、低噪红字删除按钮，支持 Esc 退出多选并卸载清理监听', async () => {
    const data = useDataStore()
    const base = data.tasks[0]!
    data.tasks = [
      { ...base, id: 'b1', title: '批量任务一', owner: 'wg', pr: 'P1', status: '待办', subs: [] },
      { ...base, id: 'b2', title: '批量任务二', owner: 'wg', pr: 'P2', status: '待办', subs: [] },
    ]
    const projection = projectWorkItems(data.tasks)
    const removeSpy = vi.spyOn(window, 'removeEventListener')

    const w = mount(TaskBatchActions, {
      props: { selectedIds: ['b1', 'b2'], items: projection.items, itemRefs: projection.refs },
      global: { stubs },
    })
    wrappers.push(w)

    // 仅 1 个实心品牌蓝主按钮（完成任务）
    const primaryButtons = w.findAll('.wao-button--primary')
    expect(primaryButtons).toHaveLength(1)
    expect(primaryButtons[0]!.text()).toBe('完成任务')

    // 危险删除使用低噪红字次按钮，而非实底 danger 块
    const deleteBtn = w.get('.batch-delete-btn')
    expect(deleteBtn.text()).toBe('删除')
    expect(deleteBtn.classes()).not.toContain('wao-button--danger')

    // Esc 退出多选
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await nextTick()
    expect(w.emitted('update:selectedIds')).toEqual([[[]]])
    expect(w.emitted('exit')).toHaveLength(1)

    w.unmount()
    wrappers.splice(wrappers.indexOf(w), 1)
    expect(removeSpy).toHaveBeenCalledWith('keydown', expect.any(Function))
  })

  it('QuadrantQuickAdd：卸载时清理 document 点击监听，不留孤立事件处理器', () => {
    const removeDocSpy = vi.spyOn(document, 'removeEventListener')
    const w = mount(QuadrantQuickAdd, {
      attachTo: document.body,
      props: { priority: 'P1', projectId: '', label: '重要不紧急' },
    })
    wrappers.push(w)
    w.unmount()
    wrappers.splice(wrappers.indexOf(w), 1)
    expect(removeDocSpy).toHaveBeenCalledWith('click', expect.any(Function), true)
  })

  it('TodoView：进入批量模式后展示干净实底操作条并支持 Esc 退出', async () => {
    const data = useDataStore()
    const base = data.tasks[0]!
    data.tasks = [
      { ...base, id: 'tv1', title: '待办主视图测试项', owner: 'wg', pr: 'P0', status: '待办', subs: [] },
    ]
    const w = mount(TodoView, { global: { stubs } })
    wrappers.push(w)
    await flushPromises()

    await w.get('.task-navigation .active').trigger('contextmenu')
    await w.get('[aria-label="批量选择"]').trigger('click')
    await nextTick()
    expect(w.find('#todo-batch-toolbar').exists()).toBe(true)
    expect(w.get('.batch-count').text()).toBe('已选 0 项')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await nextTick()
    expect(w.find('#todo-batch-toolbar').exists()).toBe(false)
  })
})
