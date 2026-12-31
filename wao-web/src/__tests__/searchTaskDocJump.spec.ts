import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import GlobalSearch from '@/components/overlays/GlobalSearch.vue'
import TaskDrawer from '@/components/task/TaskDrawer.vue'
import { useDataStore } from '@/stores/data'
import { useUiStore } from '@/stores/ui'
import { seedDataStore } from './helpers/seedDataStore'
import { DEFAULT_BUILTIN_MENUS } from '@/config/nav'

enableAutoUnmount(afterEach)

vi.mock('@/api/board', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/board')>()),
  fetchSearchDocuments: vi.fn(async () => []),
  fetchKbs: vi.fn(async () => []),
  notifyTaskManually: vi.fn<() => Promise<boolean>>().mockResolvedValue(true),
}))

vi.mock('@/api/navigationLayout', () => ({
  fetchNavigationLayout: vi.fn().mockResolvedValue({ revision: 'none', layout: null }),
}))

vi.mock('@/api/system', () => ({
  fetchBuiltinMenuRegistry: vi.fn(async () => ({ version: 1, menus: DEFAULT_BUILTIN_MENUS })),
  fetchExternalAppRegistry: vi.fn(async () => ({ version: 1, apps: [] })),
}))

vi.mock('@/api/ai', () => ({
  createAiRuns: vi.fn(async () => []),
  continueAiRun: vi.fn(async () => ({})),
  pauseAiRun: vi.fn(async () => ({})),
  fetchAiRunners: vi.fn(async () => []),
  fetchAiProjectConfig: vi.fn(async () => ({})),
  fetchTaskAiRuns: vi.fn(async () => []),
}))

function createTestRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }],
  })
}

describe('全局搜索待办关键词定位高亮与任务关联文档锚点直达', () => {
  let data: ReturnType<typeof useDataStore>
  let ui: ReturnType<typeof useUiStore>
  let taskId: string

  beforeEach(() => {
    vi.useFakeTimers()
    localStorage.clear()
    setActivePinia(createPinia())
    data = useDataStore()
    seedDataStore(data)
    ui = useUiStore()
    taskId = data.tasks[0]!.id
    data.tasks[0]!.subs = []
    data.tasks[0]!.comments = []
    HTMLElement.prototype.scrollIntoView = vi.fn()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('GlobalSearch 点击待办结果透传检索词至 ui.openTask', async () => {
    const target = data.taskById(taskId)!
    target.title = '发布前验收清单'
    target.desc = '核对灰度回滚脚本与监控告警'

    const router = createTestRouter()
    await router.push('/todo')
    const wrapper = mount(GlobalSearch, {
      global: { plugins: [router], stubs: { teleport: true } },
    })
    await flushPromises()

    await wrapper.get('input').setValue('灰度回滚')
    await flushPromises()

    const hit = wrapper.findAll('.result').find((item) => item.text().includes('发布前验收清单'))
    expect(hit).toBeTruthy()
    await hit!.trigger('click')
    await flushPromises()

    expect(ui.openTaskId).toBe(taskId)
    expect(ui.openTaskHighlightQuery).toBe('灰度回滚')
    expect(ui.openTaskHighlightVersion).toBeGreaterThan(0)
    wrapper.unmount()
  })

  it('TaskDrawer 按描述、子任务、评论顺序定位首个命中区块并施加 1.8s 短暂高亮', async () => {
    const scrollSpy = vi.fn()
    HTMLElement.prototype.scrollIntoView = scrollSpy
    const router = createTestRouter()
    await router.push('/todo')

    const target = data.taskById(taskId)!
    target.desc = '先核对灰度回滚开关状态'
    data.addSub(taskId, '检查子任务里的网关超时')
    target.comments = [
      { id: 'c-1', who: 'wg', time: '2026-12-31T10:00:00+08:00', text: '评论里提到缓存雪崩预案' },
    ]

    const wrapper = mount(TaskDrawer, {
      global: { plugins: [router] },
      attachTo: document.body,
    })

    // 1) 命中描述
    ui.openTask(taskId, undefined, '灰度回滚')
    await flushPromises()
    expect(wrapper.find('.field.search-hit-flash').exists()).toBe(true)
    expect(scrollSpy).toHaveBeenCalledWith({ block: 'center' })

    vi.advanceTimersByTime(1799)
    await flushPromises()
    expect(wrapper.find('.field.search-hit-flash').exists()).toBe(true)

    vi.advanceTimersByTime(1)
    await flushPromises()
    expect(wrapper.find('.field.search-hit-flash').exists()).toBe(false)

    // 2) 命中子任务
    scrollSpy.mockClear()
    ui.openTask(taskId, undefined, '网关超时')
    await flushPromises()
    expect(wrapper.find('.detail-subtasks.search-hit-flash').exists()).toBe(true)
    expect(scrollSpy).toHaveBeenCalledWith({ block: 'center' })

    vi.advanceTimersByTime(1800)
    await flushPromises()
    expect(wrapper.find('.detail-subtasks.search-hit-flash').exists()).toBe(false)

    // 3) 命中评论
    scrollSpy.mockClear()
    ui.openTask(taskId, undefined, '缓存雪崩')
    await flushPromises()
    const hitComment = wrapper.find('.comment.search-hit-flash')
    expect(hitComment.exists()).toBe(true)
    expect(hitComment.attributes('data-comment-id')).toBe('c-1')
    expect(scrollSpy).toHaveBeenCalledWith({ block: 'center' })

    vi.advanceTimersByTime(1800)
    await flushPromises()
    expect(wrapper.find('.comment.search-hit-flash').exists()).toBe(false)

    wrapper.unmount()
  })

  it('TaskDrawer 关闭或卸载时清理高亮定时器，避免泄漏', async () => {
    const clearSpy = vi.spyOn(globalThis, 'clearTimeout')
    const router = createTestRouter()
    await router.push('/todo')

    const target = data.taskById(taskId)!
    target.desc = '包含待清理定时器关键词'

    const wrapper = mount(TaskDrawer, {
      global: { plugins: [router] },
      attachTo: document.body,
    })

    // 关闭弹窗时清理定时器
    ui.openTask(taskId, undefined, '待清理定时器')
    await flushPromises()
    expect(wrapper.find('.field.search-hit-flash').exists()).toBe(true)

    clearSpy.mockClear()
    await wrapper.get('[title="关闭（Esc）"]').trigger('click')
    await flushPromises()
    expect(clearSpy).toHaveBeenCalled()
    expect(ui.openTaskHighlightQuery).toBe('')

    // 卸载组件时清理定时器
    ui.openTask(taskId, undefined, '待清理定时器')
    await flushPromises()
    expect(wrapper.find('.field.search-hit-flash').exists()).toBe(true)

    clearSpy.mockClear()
    wrapper.unmount()
    expect(clearSpy).toHaveBeenCalled()
    clearSpy.mockRestore()
  })

  it('TaskDrawer 点击关联文档复用 KbDetailView 的 find 与 findRequest 锚点直达', async () => {
    const router = createTestRouter()
    await router.push('/todo')

    const kb = data.kbs.find((item) => item.folders.some((f) => f.docs.some((id) => Boolean(data.docById(id)))))!
    const docId = kb.folders.flatMap((f) => f.docs).find((id) => Boolean(data.docById(id)))!
    const linkedDoc = data.docById(docId)!
    linkedDoc.bodyLoaded = true
    linkedDoc.blocks = [{ p: '这里详细记录了 OAuth 刷新超时 的排查与恢复步骤。' }]

    const target = data.taskById(taskId)!
    target.title = '认证改造：修复 OAuth 刷新超时'
    target.docs = [docId]

    ui.openTask(taskId)
    const wrapper = mount(TaskDrawer, {
      global: { plugins: [router] },
      attachTo: document.body,
    })
    await flushPromises()

    const docLink = wrapper.findAll('.side-relations .attach.link').find((el) => el.text().includes(linkedDoc.title))
    expect(docLink).toBeTruthy()
    await docLink!.trigger('click')
    await flushPromises()

    expect(router.currentRoute.value.path).toBe(`/kb/${kb.id}`)
    expect(router.currentRoute.value.query.doc).toBe(docId)
    expect(router.currentRoute.value.query.find).toBe('OAuth')
    expect(String(router.currentRoute.value.query.findRequest)).toMatch(/^\d+$/)
    expect(router.currentRoute.value.query.match).toBeUndefined()

    // 若从全局搜索带入有效关键词且文档未加载正文，则回落携带搜索关键词
    linkedDoc.bodyLoaded = false
    ui.openTask(taskId, undefined, '刷新超时')
    await flushPromises()

    const docLinkAgain = wrapper.findAll('.side-relations .attach.link').find((el) => el.text().includes(linkedDoc.title))
    expect(docLinkAgain).toBeTruthy()
    await docLinkAgain!.trigger('click')
    await flushPromises()

    expect(router.currentRoute.value.path).toBe(`/kb/${kb.id}`)
    expect(router.currentRoute.value.query.doc).toBe(docId)
    expect(router.currentRoute.value.query.find).toBe('刷新超时')
    expect(String(router.currentRoute.value.query.findRequest)).toMatch(/^\d+$/)

    wrapper.unmount()
  })
})
