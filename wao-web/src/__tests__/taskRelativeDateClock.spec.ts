import { defineComponent } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import TodoView from '@/views/TodoView.vue'
import TaskDrawer from '@/components/task/TaskDrawer.vue'
import HomeDailyWorkspace from '@/components/home/HomeDailyWorkspace.vue'
import AgendaMiniMonth from '@/components/calendar/AgendaMiniMonth.vue'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import { useCurrentDay, useToday } from '@/composables/now'
import { localTodayIso, todayIso } from '@/utils/time'
import { dueInfo } from '@/utils/domain'
import { seedDataStore } from './helpers/seedDataStore'

const testRoute = vi.hoisted(() => ({ query: {} as Record<string, string>, hash: '' }))
vi.mock('vue-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('vue-router')>()),
  useRoute: () => testRoute,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}))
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

enableAutoUnmount(afterEach)

const mountOptions = {
  global: {
    stubs: {
      Teleport: true,
      MarkdownEditor: true,
      TaskDocuments: true,
      RouterLink: true,
    },
  },
}

function setDocumentVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: state,
  })
}

function setupWorkspace(systemTime: Date) {
  vi.useFakeTimers()
  vi.setSystemTime(systemTime)
  testRoute.query = { layout: 'quadrant' }
  localStorage.clear()
  sessionStorage.clear()
  setActivePinia(createPinia())
  useSessionStore().accept({
    accountId: 'clock-test',
    member: { id: 'wg', name: '娃哥', initial: '哥', role: '管理员', color: '#4358D6' },
    identities: [],
    createdAt: '',
  })
  const data = seedDataStore()
  data.taskLoadState = 'loaded'
  data.apiLive = false
  const template = data.tasks[0]!
  data.tasks = [
    {
      ...template,
      id: 't-due-28',
      title: '数据湖 demo 代码',
      owner: 'wg',
      parts: [],
      pr: 'P1',
      status: '待办',
      due: '2026-12-28',
      start: '',
      startAt: null,
      endAt: null,
      subs: [],
    },
    {
      ...template,
      id: 't-exec-28',
      title: 'sap code review',
      owner: 'wg',
      parts: [],
      pr: 'P1',
      status: '待办',
      due: '',
      start: '2026-12-28',
      startAt: null,
      endAt: null,
      subs: [],
    },
    {
      ...template,
      id: 't-exec-27',
      title: 'SAP 人天评估',
      owner: 'wg',
      parts: [],
      pr: 'P1',
      status: '待办',
      due: '',
      start: '2026-12-27',
      startAt: null,
      endAt: null,
      subs: [],
    },
    {
      ...template,
      id: 't-overdue-23',
      title: '申请 JMS 账号权限',
      owner: 'wg',
      parts: [],
      pr: 'P1',
      status: '待办',
      due: '2026-12-23',
      start: '',
      startAt: null,
      endAt: null,
      subs: [],
    },
  ]
  return data
}

beforeEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
  setDocumentVisibility('visible')
})

afterEach(() => {
  setDocumentVisibility('visible')
  vi.useRealTimers()
})

describe('统一响应式本地日期时钟与待办相对日期一致性', () => {
  it('UTC+8 早晨 01:00 与 09:12 按本地日期计算，不因 toISOString 退回前一天', () => {
    vi.useFakeTimers()

    const earlyMorning = new Date(2026, 11, 28, 1, 0, 0)
    vi.setSystemTime(earlyMorning)
    expect(localTodayIso(earlyMorning)).toBe('2026-12-28')
    expect(todayIso()).toBe('2026-12-28')
    expect(useCurrentDay().value).toBe('2026-12-28')
    expect(useToday().value).toBe('2026-12-28')
    expect(dueInfo('2026-12-28', todayIso()).label).toBe('今天')
    expect(dueInfo('2026-12-29', todayIso()).label).toBe('明天')
    expect(dueInfo('2026-12-23', todayIso()).label).toBe('逾期 5 天')

    // 若运行环境为 UTC+8，01:00 对应 UTC 为前一天 17:00，localTodayIso 仍必须为 12-28
    const cstOneAm = new Date('2026-12-28T01:00:00+08:00')
    if (cstOneAm.getTimezoneOffset() === -480) {
      expect(cstOneAm.toISOString().slice(0, 10)).toBe('2026-12-27')
      expect(localTodayIso(cstOneAm)).toBe('2026-12-28')
    }

    const morning0912 = new Date(2026, 11, 28, 9, 12, 0)
    vi.setSystemTime(morning0912)
    expect(localTodayIso(morning0912)).toBe('2026-12-28')
    expect(useCurrentDay().value).toBe('2026-12-28')
  })

  it('2026-12-27 23:59 → 2026-12-28 00:01 跨午夜自动刷新，详情与四象限、执行日、逾期与侧栏图标完全一致', async () => {
    const data = setupWorkspace(new Date(2026, 11, 27, 23, 59, 0))
    const wrapper = mount(TodoView, mountOptions)
    await flushPromises()

    // 打开 12-28 截止任务的详情，复现左详情 + 右四象限同屏
    await wrapper.get('#quadrant-item-t-due-28 .quadrant-title').trigger('click')
    await flushPromises()

    // 2026-12-27 23:59：左详情、右四象限、侧栏智能图标均以 12-27 为基准
    expect(data.today).toBe('2026-12-27')
    expect(wrapper.get('.quadrant-detail .due-trigger').text()).toContain('12月28日，明天')
    expect(wrapper.get('#quadrant-item-t-due-28 .quadrant-due').text()).toBe('明天')
    expect(wrapper.get('#quadrant-item-t-exec-28 .quadrant-execution').text()).toBe('12-28执行')
    expect(wrapper.get('#quadrant-item-t-exec-27 .quadrant-execution').text()).toBe('今天执行')
    expect(wrapper.get('#quadrant-item-t-overdue-23 .quadrant-due').text()).toBe('逾期 4 天')
    expect(wrapper.get('[data-scope="today"] .smart-icon').attributes('data-day')).toBe('27')
    expect(wrapper.get('[data-scope="week"] .smart-icon').attributes('data-day')).toBe('Su')

    // 跨越本地午夜到 2026-12-28 00:01，无需刷新页面或切换路由
    await vi.advanceTimersByTimeAsync(2 * 60 * 1000)
    await flushPromises()

    expect(data.today).toBe('2026-12-28')
    expect(wrapper.get('.quadrant-detail .due-trigger').text()).toContain('12月28日，今天')
    expect(wrapper.get('#quadrant-item-t-due-28 .quadrant-due').text()).toBe('今天')
    expect(wrapper.get('#quadrant-item-t-exec-28 .quadrant-execution').text()).toBe('今天执行')
    expect(wrapper.get('#quadrant-item-t-exec-27 .quadrant-execution').text()).toBe('12-27执行')
    expect(wrapper.get('#quadrant-item-t-overdue-23 .quadrant-due').text()).toBe('逾期 5 天')
    expect(wrapper.get('[data-scope="today"] .smart-icon').attributes('data-day')).toBe('28')
    expect(wrapper.get('[data-scope="week"] .smart-icon').attributes('data-day')).toBe('Mo')

    // 切到「今天」侧栏筛选，确认 12-28 截止与 12-28 执行任务均命中今天（12-27 执行任务不再出现在今天）
    await wrapper.get('[data-scope="today"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('数据湖 demo 代码')
    expect(wrapper.text()).toContain('sap code review')
    expect(wrapper.text()).not.toContain('SAP 人天评估')
  })

  it('合盖睡眠跨日后通过 visibilitychange / focus / pageshow 立即刷新，2026-12-28 09:12 同屏零错位', async () => {
    const data = setupWorkspace(new Date(2026, 11, 27, 22, 0, 0))
    const todo = mount(TodoView, mountOptions)
    await flushPromises()

    await todo.get('#quadrant-item-t-due-28 .quadrant-title').trigger('click')
    await flushPromises()
    expect(todo.get('#quadrant-item-t-due-28 .quadrant-due').text()).toBe('明天')

    // 模拟 Mac 合盖休眠跨过午夜，定时器未触发，直接跳到 2026-12-28 09:12
    setDocumentVisibility('hidden')
    vi.setSystemTime(new Date(2026, 11, 28, 9, 12, 0))
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()
    // 隐藏态不提前刷新，恢复可见时立刻同步
    setDocumentVisibility('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()

    expect(data.today).toBe('2026-12-28')
    expect(todo.get('.quadrant-detail .due-trigger').text()).toContain('12月28日，今天')
    expect(todo.get('#quadrant-item-t-due-28 .quadrant-due').text()).toBe('今天')
    expect(todo.get('#quadrant-item-t-exec-28 .quadrant-execution').text()).toBe('今天执行')
    expect(todo.get('#quadrant-item-t-exec-27 .quadrant-execution').text()).toBe('12-27执行')

    // 再次跨日唤醒：通过 window focus 刷新到 2026-12-29
    vi.setSystemTime(new Date(2026, 11, 29, 8, 30, 0))
    window.dispatchEvent(new Event('focus'))
    await flushPromises()

    expect(data.today).toBe('2026-12-29')
    expect(todo.get('#quadrant-item-t-due-28 .quadrant-due').text()).toBe('逾期 1 天')
    expect(todo.get('.quadrant-detail .due-trigger').text()).toContain('已延期 1 天')

    // 再通过 pageshow 刷新到 2026-12-30
    vi.setSystemTime(new Date(2026, 11, 30, 8, 30, 0))
    window.dispatchEvent(new Event('pageshow'))
    await flushPromises()

    expect(data.today).toBe('2026-12-30')
    expect(todo.get('#quadrant-item-t-due-28 .quadrant-due').text()).toBe('逾期 2 天')
  })

  it('首页今日待办、任务抽屉与日历小月历今日高亮接入同一响应式日期源，跨午夜同步更新', async () => {
    const data = setupWorkspace(new Date(2026, 11, 27, 23, 59, 0))
    vi.spyOn(data, 'ensureDocsLoaded').mockResolvedValue(true)
    vi.spyOn(data, 'ensureDocLoaded').mockResolvedValue(false)
    useUiStore().openTask('t-due-28')

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }],
    })
    await router.push('/')

    const home = mount(HomeDailyWorkspace, { global: { plugins: [router] } })
    const drawer = mount(TaskDrawer, {
      global: {
        plugins: [router],
        stubs: { Teleport: true, MarkdownEditor: true, TaskDocuments: true },
      },
    })
    // 通过父组件直接绑定 data.today，验证不手动 setProps 时日历今日高亮自动跟随跨午夜切换
    const CalendarHost = defineComponent({
      components: { AgendaMiniMonth },
      setup: () => ({ data, days: new Set<string>(), labels: ['一', '二', '三', '四', '五', '六', '日'] }),
      template: '<AgendaMiniMonth selected="2026-12-27" :today="data.today" :days="days" :labels="labels" />',
    })
    const miniMonth = mount(CalendarHost)
    await flushPromises()

    // 12-27 23:59：今日待办仅包含 12-23 逾期任务，抽屉显示「明天」，日历高亮 27 日
    expect(home.text()).not.toContain('数据湖 demo 代码')
    expect(drawer.get('.due-hint').text()).toBe('明天')
    expect(miniMonth.get('button.today').text()).toBe('27')

    // 跨午夜到 12-28 00:01
    await vi.advanceTimersByTimeAsync(2 * 60 * 1000)
    await flushPromises()

    expect(data.today).toBe('2026-12-28')
    expect(home.text()).toContain('数据湖 demo 代码')
    expect(home.text()).toContain('今天')
    expect(drawer.get('.due-hint').text()).toBe('今天')
    expect(miniMonth.get('button.today').text()).toBe('28')
  })

  it('清单列表视图与侧栏「今天/明天/最近 7 天」在跨午夜后同步刷新相对日期与可见范围', async () => {
    const data = setupWorkspace(new Date(2026, 11, 27, 23, 59, 0))
    testRoute.query = { layout: 'list' }
    const wrapper = mount(TodoView, mountOptions)
    await flushPromises()

    // 12-27 23:59：12-28 截止任务在列表行显示「明天」，且侧栏存在「明天」智能清单
    expect(wrapper.find('[data-scope="tomorrow"]').exists()).toBe(true)
    const row28Before = wrapper.findAll('.checklist-row').find((row) => row.text().includes('数据湖 demo 代码'))!
    expect(row28Before.text()).toContain('明天')

    // 跨午夜到 12-28 00:01：12-28 截止任务在列表行自动变为「今天」，无 12-29 任务时「明天」智能清单自动收起
    await vi.advanceTimersByTimeAsync(2 * 60 * 1000)
    await flushPromises()

    expect(data.today).toBe('2026-12-28')
    expect(wrapper.find('[data-scope="tomorrow"]').exists()).toBe(false)
    const row28After = wrapper.findAll('.checklist-row').find((row) => row.text().includes('数据湖 demo 代码'))!
    expect(row28After.text()).toContain('今天')
  })
})
