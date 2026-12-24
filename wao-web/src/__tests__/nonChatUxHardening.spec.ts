import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { ref } from 'vue'
import TimeAnchorSettingsModal from '@/components/calendar/TimeAnchorSettingsModal.vue'
import ProjectChecklistView from '@/components/task/ProjectChecklistView.vue'
import CalendarView from '@/views/CalendarView.vue'
import ProjectsView from '@/views/ProjectsView.vue'
import NotesView from '@/views/NotesView.vue'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { useTimeAnchorsStore } from '@/stores/timeAnchors'
import { pageVisibleKey } from '@/composables/pageVisibility'
import { projectWorkItems } from '@/utils/projectWorkItems'
import {
  TIME_ANCHORS_PREFERENCE_KEY,
  defaultTimeAnchorsConfig,
  recommendedTimeAnchors,
  serializeTimeAnchorsConfig,
} from '@/utils/timeAnchors'
import { http } from '@/api/http'
import { fetchPreference, savePreference } from '@/api/favorites'
import { fetchAlternateWorkWeek, saveAlternateWorkWeek } from '@/api/workSchedule'
import { fetchHolidaySettings, saveHolidaySettings } from '@/api/holiday'
import { seedDataStore } from './helpers/seedDataStore'
import type { AlternateWorkWeekSchedule } from '@/utils/workSchedule'

vi.mock('@/api/favorites', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/favorites')>()),
  fetchPreference: vi.fn(async () => ''),
  savePreference: vi.fn(async () => undefined),
}))
vi.mock('@/api/agenda', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/agenda')>()),
  fetchAgenda: vi.fn(async () => []),
  fetchFeeds: vi.fn(async () => []),
  fetchFeed: vi.fn(async () => null),
  changeAgenda: vi.fn(),
}))
vi.mock('@/api/workdayRhythm', () => ({
  fetchWorkdayRhythm: vi.fn(async () => ({ blocks: [] })),
}))
vi.mock('@/api/workSchedule', () => ({
  fetchAlternateWorkWeek: vi.fn(async (today: string) => ({
    enabled: false,
    anchorWeek: today,
    anchorType: 'small' as const,
  })),
  saveAlternateWorkWeek: vi.fn(async (v: AlternateWorkWeekSchedule) => v),
}))
vi.mock('@/api/holiday', () => ({
  fetchHolidayEvents: vi.fn(async () => ({ events: [], years: [] })),
  fetchHolidaySettings: vi.fn(async () => ({
    selectedInternationalCategories: [],
    availableInternationalCategories: [{ code: 'GLOBAL', name: '国际节日', description: '国际常见节日' }],
    reminderChannelAvailable: true,
    reminderChannelHint: '',
  })),
  saveHolidaySettings: vi.fn(async (categories: string[]) => ({
    selectedInternationalCategories: categories,
    availableInternationalCategories: [{ code: 'GLOBAL', name: '国际节日', description: '国际常见节日' }],
    reminderChannelAvailable: true,
    reminderChannelHint: '',
  })),
  saveHolidayReminder: vi.fn(),
}))
vi.mock('@/api/importantDates', () => ({
  fetchFamilyImportantDates: vi.fn(async () => ({
    items: [],
    events: [],
    reminderChannelAvailable: true,
    reminderChannelHint: '',
    groupChannelAvailable: true,
    groupChannelHint: '',
  })),
}))
vi.mock('@/api/caldav', () => ({
  fetchCaldavAccounts: vi.fn(async () => []),
  fetchCaldavEvents: vi.fn(async () => []),
}))
vi.mock('@/api/attendance', () => ({
  fetchAttendance: vi.fn(async () => ({ config: { status: 'UNCONFIGURED' }, days: [] })),
  syncAttendance: vi.fn(),
}))
vi.mock('@/api/noteAiWorkflows', () => ({
  fetchNoteAiWorkflows: vi.fn(async () => []),
  retryNoteAiWorkflow: vi.fn(),
  startSavedNoteStage: vi.fn(),
}))
vi.mock('@/api/noteDiscoveries', () => ({
  fetchDiscoveryCurrent: vi.fn(async () => ({ discovery: null, automationState: 'OFF', revision: '' })),
  fetchDiscoveryPage: vi.fn(async () => ({ items: [], nextCursor: null })),
  fetchDiscoverySource: vi.fn(),
  feedbackDiscovery: vi.fn(),
  clearDiscoveryLegacyCache: vi.fn(),
}))
vi.mock('@/api/notePublicShare', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/notePublicShare')>()),
  listNoteShares: vi.fn(async () => []),
}))
vi.mock('@/api/notePolishVersions', () => ({
  fetchNotePolishVersions: vi.fn(async () => []),
  saveNotePolishVersion: vi.fn(),
}))
vi.mock('@/api/noteOriginals', () => ({
  freezeNoteAiInput: vi.fn(),
  retainNoteAiResult: vi.fn(),
  fetchNoteOriginals: vi.fn(async () => ({ before: null, initial: null, explanation: '', appliedRev: null })),
}))
vi.mock('@/api/board', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/board')>()),
  fetchNoteTags: vi.fn(async () => []),
  fetchDocs: vi.fn(async () => []),
  fetchKbs: vi.fn(async () => []),
}))

enableAutoUnmount(afterEach)

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function acceptMember(id: string, name: string) {
  const session = useSessionStore()
  const member = { id, name, initial: name[0] ?? '我', color: '#4358d6', role: '管理员' }
  session.accept({
    accountId: `acc-${id}`,
    member,
    identities: [],
    createdAt: '2026-12-23T09:00:00+08:00',
  })
  session.members = [member]
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  setActivePinia(createPinia())
  vi.restoreAllMocks()
  vi.mocked(fetchPreference).mockReset().mockResolvedValue('')
  vi.mocked(savePreference).mockReset().mockResolvedValue(undefined)
  vi.mocked(fetchAlternateWorkWeek).mockReset().mockImplementation(async (today: string) => ({
    enabled: false,
    anchorWeek: today,
    anchorType: 'small',
  }))
  vi.mocked(saveAlternateWorkWeek).mockReset().mockImplementation(async (v) => v)
  vi.mocked(fetchHolidaySettings).mockReset().mockResolvedValue({
    selectedInternationalCategories: [],
    availableInternationalCategories: [{ code: 'GLOBAL', name: '国际节日', description: '国际常见节日' }],
    reminderChannelAvailable: true,
    reminderChannelHint: '',
  })
  vi.mocked(saveHolidaySettings).mockReset().mockImplementation(async (categories: string[]) => ({
    selectedInternationalCategories: categories,
    availableInternationalCategories: [{ code: 'GLOBAL', name: '国际节日', description: '国际常见节日' }],
    reminderChannelAvailable: true,
    reminderChannelHint: '',
  }))
})

afterEach(() => {
  vi.useRealTimers()
})

describe('PR #304 P2：个人时间锚点弹窗 390px 窄屏星期芯片布局', () => {
  it('自定义星期在移动端采用 7 列等分网格（无 6+1 孤儿折行）且保持 7 枚芯片交互正常', async () => {
    acceptMember('wg', '娃哥')
    vi.spyOn(http, 'get').mockResolvedValue({
      data: { code: 0, message: 'ok', data: { value: '' }, timestamp: 0 },
    } as never)

    const w = mount(TimeAnchorSettingsModal, {
      props: { today: '2026-12-23' },
      global: { stubs: { teleport: true } },
    })
    await flushPromises()

    await w.findAll('button').find((b) => b.text().includes('一键启用推荐配置'))!.trigger('click')
    await w.findAll('.ta-row-main')[0]!.trigger('click')
    await w.findAll('.ta-seg-btn').find((b) => b.text().includes('自定义星期'))!.trigger('click')

    const chips = w.findAll('.ta-weekday-row .ta-weekday-chip')
    expect(chips).toHaveLength(7)

    const sfc = readFileSync(
      resolve(process.cwd(), 'src/components/calendar/TimeAnchorSettingsModal.vue'),
      'utf8',
    )
    const mobileBlock = sfc.slice(sfc.indexOf('@media (max-width: 650px)'))
    expect(mobileBlock).toMatch(/\.ta-weekday-row\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:\s*repeat\(7,\s*minmax\(0,\s*1fr\)\);/s)
    expect(mobileBlock).toMatch(/\.ta-weekday-chip\s*\{[^}]*width:\s*100%;[^}]*min-width:\s*0;[^}]*min-height:\s*44px;/s)
  })
})

describe('ProjectChecklistView：任务摘要清洗 Markdown 语法标记', () => {
  it('显示详情模式下用 plainPreview 清洗 Markdown，不裸露 ### / ** / - [ ] / 链接语法', () => {
    const data = seedDataStore()
    data.tasks = [
      {
        ...data.tasks[0]!,
        id: 't-md',
        title: '评审方案',
        desc: '### 核心结论\n- [ ] 核对 **预算** 与 [需求文档](https://example.com/spec) `v2`',
        status: '待办',
        subs: [],
      },
      {
        ...data.tasks[0]!,
        id: 't-hr-only',
        title: '仅分隔线任务',
        desc: '---',
        status: '待办',
        subs: [],
      },
    ]
    const projection = projectWorkItems(data.tasks)
    const wrapper = mount(ProjectChecklistView, {
      props: {
        items: projection.items,
        contextItems: projection.items,
        itemRefs: projection.refs,
        showDone: false,
        collapsed: [],
        query: '',
        todoView: {
          layout: 'list',
          sort: 'manual',
          direction: 'asc',
          group: 'none',
          showDetails: true,
          showDone: false,
        },
      },
      global: {
        provide: { [pageVisibleKey as symbol]: ref(true) },
        stubs: {
          RouterLink: { name: 'RouterLink', props: ['to'], template: '<a><slot /></a>' },
          TaskDocuments: true,
          CellMenu: { template: '<div><slot /></div>' },
          MarkdownEditor: { template: '<div />' },
        },
      },
    })

    const previews = wrapper.findAll('.row-preview')
    expect(previews).toHaveLength(1)
    const text = previews[0]!.text()
    expect(text).toContain('核心结论')
    expect(text).toContain('核对 预算 与 需求文档 v2')
    expect(text).not.toContain('###')
    expect(text).not.toContain('**')
    expect(text).not.toContain('[ ]')
    expect(text).not.toContain('https://example.com/spec')
    expect(text).not.toContain('`')
  })
})

describe('时间锚点与日历配置：防连击 inflight 守卫与异步竞态保护', () => {
  it('useTimeAnchorsStore.dismissForDate / restoreDismissedForDate 在途期间拦截重复点击', async () => {
    acceptMember('wg', '娃哥')
    const store = useTimeAnchorsStore()
    const initialConfig = {
      ...defaultTimeAnchorsConfig(),
      enabled: true,
      anchors: recommendedTimeAnchors(),
    }
    const raw = serializeTimeAnchorsConfig(initialConfig, '2026-12-23')
    store.adoptRemote(initialConfig, raw)

    const putDeferred = deferred<{ data: { code: number; message: string; data: null; timestamp: number } }>()
    const putSpy = vi.spyOn(http, 'put').mockReturnValue(putDeferred.promise as never)

    const first = store.dismissForDate('off-work-ddl', '2026-12-23')
    const second = store.dismissForDate('off-work-ddl', '2026-12-23')
    expect(store.mutating).toBe(true)
    expect(await second).toBe(false)
    expect(putSpy).toHaveBeenCalledTimes(1)

    putDeferred.resolve({ data: { code: 0, message: 'ok', data: null, timestamp: 0 } })
    expect(await first).toBe(true)
    expect(store.mutating).toBe(false)

    // restoreDismissedForDate 同样拦截并发连击
    const restoreDeferred = deferred<{ data: { code: number; message: string; data: null; timestamp: number } }>()
    putSpy.mockReturnValueOnce(restoreDeferred.promise as never)
    const r1 = store.restoreDismissedForDate('2026-12-23')
    const r2 = store.restoreDismissedForDate('2026-12-23')
    expect(await r2).toBe(false)
    expect(putSpy).toHaveBeenCalledTimes(2)
    restoreDeferred.resolve({ data: { code: 0, message: 'ok', data: null, timestamp: 0 } })
    expect(await r1).toBe(true)
    expect(store.mutating).toBe(false)
  })

  it('CalendarView 大小周保存防连击，且旧请求慢返回不会覆盖新请求结果', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }],
    })
    const data = useDataStore(pinia)
    data.today = '2026-12-23'
    acceptMember('wg', '娃哥')

    const firstLoad = deferred<AlternateWorkWeekSchedule>()
    const secondLoad = deferred<AlternateWorkWeekSchedule>()
    vi.mocked(fetchAlternateWorkWeek)
      .mockReturnValueOnce(firstLoad.promise)
      .mockReturnValueOnce(secondLoad.promise)

    const saveDeferred = deferred<AlternateWorkWeekSchedule>()
    vi.mocked(saveAlternateWorkWeek).mockReturnValue(saveDeferred.promise)

    vi.spyOn(http, 'get').mockImplementation(async (url: string) => {
      if (url.includes(TIME_ANCHORS_PREFERENCE_KEY)) {
        return { data: { code: 0, message: 'ok', data: { value: '' }, timestamp: 0 } } as never
      }
      return { data: { code: 0, message: 'ok', data: [], timestamp: 0 } } as never
    })

    const w = mount(CalendarView, {
      global: { plugins: [pinia, router], stubs: { teleport: true } },
    })
    await flushPromises()

    // 打开大小周配置并触发一次手动重试加载（模拟快速重拉），新请求先返回 enabled=true，旧请求后返回 enabled=false
    const vm = w.vm as unknown as {
      retryLoadWorkSchedule: () => Promise<void>
      openWorkScheduleConfig: () => void
      submitWorkSchedule: () => Promise<void>
      workSchedule: AlternateWorkWeekSchedule
    }
    const retryPromise = vm.retryLoadWorkSchedule()
    secondLoad.resolve({ enabled: true, anchorWeek: '2026-12-21', anchorType: 'big' })
    await retryPromise
    firstLoad.resolve({ enabled: false, anchorWeek: '2026-12-21', anchorType: 'small' })
    await flushPromises()
    expect(vm.workSchedule.enabled).toBe(true)

    // 连续两次提交大小周配置：仅发起一次保存请求
    vm.openWorkScheduleConfig()
    const s1 = vm.submitWorkSchedule()
    const s2 = vm.submitWorkSchedule()
    expect(vi.mocked(saveAlternateWorkWeek)).toHaveBeenCalledTimes(1)
    saveDeferred.resolve({ enabled: true, anchorWeek: '2026-12-21', anchorType: 'big' })
    await Promise.all([s1, s2])
  })
})

describe('ProjectsView：拖拽防误点计时器替换与卸载清理', () => {
  it('连续拖拽不会让旧计时器提前解除点击屏蔽，且卸载时清空未触发计时器', async () => {
    vi.useFakeTimers()
    const data = seedDataStore()
    data.projects = [
      { ...data.projects[0]!, id: 'p1', name: '项目一', area: 'career' },
      { ...data.projects[0]!, id: 'p2', name: '项目二', area: 'career' },
    ]
    acceptMember('wg', '娃哥')

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/projects', component: ProjectsView },
        { path: '/projects/:id', component: { template: '<div />' } },
      ],
    })
    await router.push('/projects')
    const wrapper = mount(ProjectsView, { global: { plugins: [router] } })
    await flushPromises()

    const cards = wrapper.findAll('.proj-card')
    expect(cards.length).toBeGreaterThanOrEqual(2)

    // 第一次拖拽排序（t=0）
    await cards[0]!.trigger('dragstart')
    await cards[1]!.trigger('drop', { clientY: 100 })
    // t=300ms 时再次拖拽排序，应重置 500ms 计时器（新到期时间为 t=800ms）
    vi.advanceTimersByTime(300)
    await cards[0]!.trigger('dragstart')
    await cards[1]!.trigger('drop', { clientY: 100 })

    // t=550ms：若旧计时器未被清理，此时 suppressProjectClick 已被误清空并导致卡片触发路由跳转
    vi.advanceTimersByTime(250)
    await cards[0]!.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/projects')

    // 再次拖拽后立即卸载组件：验证 500ms 防误点计时器句柄被正确 clearTimeout 清理
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout')
    await cards[0]!.trigger('dragstart')
    await cards[1]!.trigger('drop', { clientY: 100 })
    const timerIdx = setTimeoutSpy.mock.calls.findIndex((call) => call[1] === 500)
    expect(timerIdx).toBeGreaterThanOrEqual(0)
    const suppressHandle = setTimeoutSpy.mock.results[timerIdx]!.value
    const timersBeforeUnmount = vi.getTimerCount()
    wrapper.unmount()
    expect(clearTimeoutSpy).toHaveBeenCalledWith(suppressHandle)
    expect(vi.getTimerCount()).toBe(timersBeforeUnmount - 1)
  })
})

describe('NotesView：置顶列表切账号防竞态与 workflowTimer 正确清理', () => {
  it('切账号后旧成员慢返回的 note-pins 响应不会覆盖新成员置顶状态', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const data = seedDataStore()
    data.apiLive = true
    data.kbs = [{ id: 'kb-notes', name: '小记', icon: 'ri-quill-pen-fill', color: '#4358d6', project: null, desc: '', perm: '仅自己', notes: true, folders: [] }]
    data.docs = {
      'n-old': { id: 'n-old', kbId: 'kb-notes', title: '旧成员小记', author: 'wd', updated: '2026-12-23T10:00:00+08:00', created: '2026-12-23T10:00:00+08:00', blocks: [], content: { version: 1, document: null, markdown: '旧正文' }, tags: [], links: [], backlinks: [] },
      'n-new': { id: 'n-new', kbId: 'kb-notes', title: '新成员小记', author: 'wg', updated: '2026-12-23T10:00:00+08:00', created: '2026-12-23T10:00:00+08:00', blocks: [], content: { version: 1, document: null, markdown: '新正文' }, tags: [], links: [], backlinks: [] },
    }
    data.loadStates.docs = 'loaded'
    data.loadStates.knowledge = 'loaded'
    acceptMember('wd', '娃弟')

    const oldPins = deferred<string>()
    const newPins = deferred<string>()
    vi.mocked(fetchPreference).mockImplementation((key: string) => {
      if (key === 'note-pins-v1') {
        return useSessionStore().currentUser.id === 'wd' ? oldPins.promise : newPins.promise
      }
      return Promise.resolve('')
    })

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }],
    })
    const wrapper = mount(NotesView, {
      global: {
        plugins: [pinia, router],
        stubs: {
          MarkdownEditor: { template: '<div />' },
          NoteComposer: { template: '<div />' },
          teleport: true,
        },
      },
    })
    await flushPromises()

    // 切换账号到 wg，新成员先收到自己的置顶列表，旧成员的慢响应后到达
    acceptMember('wg', '娃哥')
    await flushPromises()
    newPins.resolve(JSON.stringify(['n-new']))
    await flushPromises()
    oldPins.resolve(JSON.stringify(['n-old']))
    await flushPromises()

    expect(wrapper.find('[aria-label="已置顶"]').exists()).toBe(true)
    const pinnedCards = wrapper.findAll('[data-note-id]').filter((el) => el.find('[aria-label="已置顶"]').exists())
    expect(pinnedCards.map((el) => el.attributes('data-note-id'))).toEqual(['n-new'])

    // 确认 onBeforeUnmount 使用 clearTimeout(workflowTimer) 而不是 clearInterval(workflowTimer)
    const notesSfc = readFileSync(resolve(process.cwd(), 'src/views/NotesView.vue'), 'utf8')
    expect(notesSfc).not.toContain('clearInterval(workflowTimer)')
    expect(notesSfc).toContain('clearTimeout(workflowTimer)')
  })
})
