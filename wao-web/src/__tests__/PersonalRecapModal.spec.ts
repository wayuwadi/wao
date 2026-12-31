import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import PersonalRecapModal from '@/components/home/PersonalRecapModal.vue'
import { resetPersonalRecapStateForTest, usePersonalRecap } from '@/composables/usePersonalRecap'
import { resetAutoEvolveStateForTest } from '@/composables/useAutoEvolve'
import { clearToasts, runToastAction, useToastHost } from '@/composables/toast'
import { useConversations } from '@/stores/conversations'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { useWeReadStore } from '@/stores/weread'
import { fetchVoiceRecordings } from '@/api/voiceRecordings'
import { ensureSelfRoom, send as sendConversationMessage } from '@/api/conversations'
import { fetchAutoEvolveCurrent } from '@/api/autoEvolve'
import { fetchWeReadBinding, fetchWeReadOverview } from '@/api/weread'
import * as personalRecapUtils from '@/utils/personalRecap'

vi.mock('@/api/voiceRecordings', () => ({
  fetchVoiceRecordings: vi.fn(async () => []),
}))

vi.mock('@/api/autoEvolve', () => ({
  fetchAutoEvolveCurrent: vi.fn(async () => ({
    active: null,
    recent: [],
    quotaHint: { agyWeeklyRemainPct: null, agyFiveHourRemainPct: null, codexRemainPct: null },
    orcaOnline: false,
  })),
  startAutoEvolveRun: vi.fn(),
  stopAutoEvolveRun: vi.fn(),
}))

vi.mock('@/api/conversationEvents', () => ({
  connectConversationEvents: vi.fn(() => () => undefined),
}))

vi.mock('@/api/weread', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/weread')>()
  return {
    ...actual,
    fetchWeReadBinding: vi.fn(async () => ({
      bound: false,
      keyHint: null,
      shareReadingEnabled: true,
      lastSyncedAt: null,
    })),
    fetchWeReadOverview: vi.fn(async () => null),
  }
})

vi.mock('@/api/conversations', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/conversations')>()
  return {
    ...actual,
    ensureSelfRoom: vi.fn(async () => 'room-self-1'),
    send: vi.fn(async () => 99),
  }
})

function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { template: '<div />' } },
      { path: '/notes', component: { template: '<div />' } },
      { path: '/communication', component: { template: '<div />' } },
    ],
  })
}

const wrappers: ReturnType<typeof mount>[] = []

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-30T20:00:00+08:00'))
  vi.clearAllMocks()
  clearToasts()
  resetPersonalRecapStateForTest()
  resetAutoEvolveStateForTest()
  setActivePinia(createPinia())
  const session = useSessionStore()
  session.account = {
    accountId: 'acc-1',
    member: { id: 'u1', name: '测试成员' },
  } as never
  const data = useDataStore()
  vi.spyOn(data, 'ensureDomainsLoaded').mockResolvedValue(undefined)
})

afterEach(() => {
  wrappers.splice(0).forEach((w) => w.unmount())
  clearToasts()
  resetPersonalRecapStateForTest()
  resetAutoEvolveStateForTest()
  vi.useRealTimers()
})

describe('PersonalRecapModal', () => {
  it('展示 5 维实数据、支持今日/本周切换与待办超 5 条展开，并支持三大一键收口', async () => {
    const data = useDataStore()
    data.apiLive = false
    data.kbs = [
      { id: 'kb-notes', name: '小记', icon: 'ri-quill-pen-line', color: '#4358d6', project: null, desc: '', folders: [{ id: 'f-notes', name: '默认', docs: [] }], notes: true },
      { id: 'kb-wiki', name: '产品知识库', icon: 'ri-book-2-line', color: '#2c8a5b', project: null, desc: '', folders: [{ id: 'f-wiki', name: '默认', docs: [] }], notes: false },
    ]
    data.tasks = Array.from({ length: 6 }, (_, idx) => ({
      id: `t-${idx + 1}`,
      title: `今日已完成任务 ${idx + 1}`,
      project: 'p1',
      status: '已完成',
      pr: idx === 0 ? 'P0' : 'P2',
      owner: 'u1',
      parts: [],
      due: '2026-12-30',
      desc: '',
      steps: [],
      subs: [],
      files: [],
      docs: [],
      linkTasks: [],
      comments: [],
      custom: [],
      activity: [],
      completedAt: '2026-12-30T15:00:00+08:00',
    }))
    data.docs['d-1'] = {
      id: 'd-1',
      title: '今日复盘随手记',
      author: 'u1',
      created: '2026-12-30T10:00:00+08:00',
      updated: '2026-12-30T10:00:00+08:00',
      links: [],
      blocks: [],
      backlinks: [],
      kbId: 'kb-notes',
    }
    data.docs['d-2'] = {
      id: 'd-2',
      title: 'Wave 5C 视觉规范复核',
      author: 'u1',
      created: '2026-12-28T10:00:00+08:00',
      updated: '2026-12-30T16:30:00+08:00',
      links: [],
      blocks: [],
      backlinks: [],
      kbId: 'kb-wiki',
    }

    vi.mocked(fetchWeReadBinding).mockResolvedValueOnce({
      bound: true,
      keyHint: 'wr***',
      shareReadingEnabled: true,
      lastSyncedAt: '2026-12-30T19:00:00+08:00',
    })
    vi.mocked(fetchWeReadOverview).mockResolvedValueOnce({
      stale: false,
      weeklyDurationSec: 10_800,
      weeklyCompareSec: 600,
      weeklyActiveDays: 3,
      streakDays: 5,
      dailyBars: [{ date: '2026-12-30', label: '周三', durationSec: 3_600 }],
      shelfTotalCount: 12,
      ebookCount: 10,
      albumCount: 2,
      mpCount: 0,
      topBooks: [
        {
          bookId: 'b1',
          title: '原则',
          author: '达利欧',
          cover: '',
          category: '',
          progress: 55,
          readingTimeSec: 7_200,
          readUpdateTime: 1798620000,
          finishReading: false,
          isTop: true,
          secret: 0,
          noteCount: 8,
          reviewCount: 0,
          bookmarkCount: 0,
          totalNoteCount: 8,
          readerLink: '',
          deepLink: '',
        },
      ],
      books: [],
    })
    vi.mocked(fetchVoiceRecordings).mockResolvedValueOnce([
      {
        id: 'v1',
        folderId: null,
        source: 'mac',
        externalVoiceId: 'e1',
        externalVersion: 1,
        title: '晚间站会录音',
        recordedAt: new Date('2026-12-30T18:30:00+08:00').getTime(),
        durationMs: 12 * 60_000,
        excerpt: '行动项：完成 Wave 5A 复盘卡片',
        hasRawHtml: false,
        hasAnalysis: true,
        userEdited: false,
        waoTemplateId: null,
        archivedDocId: null,
      },
    ])
    vi.mocked(fetchAutoEvolveCurrent).mockResolvedValueOnce({
      active: null,
      recent: [
        {
          id: 'ae-1',
          ownerMemberId: 'u1',
          status: 'COMPLETED',
          scope: 'pc',
          focusPrompt: null,
          autoDecide: true,
          stopAt: '2026-12-30T21:00:00+08:00',
          maxRounds: 4,
          currentRound: 2,
          minQuotaPct: 15,
          dispatchId: null,
          stopReason: 'COMPLETED',
          deliveredPrs: [{ number: 435, title: '个人复盘聚合卡', url: 'https://example.test/pr/435', sha: 'abc1234' }],
          events: [],
          summaryMarkdown: null,
          startedAt: '2026-12-30T14:00:00+08:00',
          endedAt: '2026-12-30T16:00:00+08:00',
          updatedAt: '2026-12-30T16:00:00+08:00',
          orcaOnline: true,
          notice: null,
        },
      ],
      quotaHint: { agyWeeklyRemainPct: 80, agyFiveHourRemainPct: 90, codexRemainPct: 70 },
      orcaOnline: true,
    })

    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })

    const router = makeRouter()
    const wrapper = mount(PersonalRecapModal, {
      global: { plugins: [router], stubs: { teleport: true } },
    })
    wrappers.push(wrapper)

    const recap = usePersonalRecap()
    recap.openModal('today')
    await flushPromises()

    expect(wrapper.get('[data-testid="recap-kpi-bar"]').text()).toContain('完成 6 项待办')
    expect(wrapper.get('[data-testid="recap-kpi-bar"]').text()).toContain('记 2 篇沉淀')
    expect(wrapper.get('[data-testid="recap-kpi-bar"]').text()).toContain('读 1.0h')
    expect(wrapper.get('[data-testid="recap-kpi-bar"]').text()).toContain('交付 1 项')

    // KPI 非零值均不带 is-zero 降权类
    expect(wrapper.get('[data-testid="recap-kpi-tasks"]').classes()).not.toContain('is-zero')
    expect(wrapper.get('[data-testid="recap-kpi-writings"]').classes()).not.toContain('is-zero')
    expect(wrapper.get('[data-testid="recap-kpi-reading"]').classes()).not.toContain('is-zero')
    expect(wrapper.get('[data-testid="recap-kpi-deliveries"]').classes()).not.toContain('is-zero')

    // 非空「小记与知识库沉淀」卡片同时覆盖小记（新建）与知识库文档（更新）
    const docsSection = wrapper.get('[data-testid="recap-section-docs"]')
    expect(docsSection.text()).toContain('小记 1 · 文档 1')
    expect(docsSection.text()).toContain('今日复盘随手记')
    expect(docsSection.text()).toContain('Wave 5C 视觉规范复核')
    expect(docsSection.text()).toContain('新建')
    expect(docsSection.text()).toContain('更新')

    // 顶部周期工具条固定在滚动容器外部，且滚动容器随 scrollTop 动态切换上下渐隐遮罩
    const toolbar = wrapper.get('[data-testid="recap-toolbar"]')
    const scrollBody = wrapper.get('[data-testid="recap-scroll-body"]')
    expect(scrollBody.element.contains(toolbar.element)).toBe(false)
    Object.defineProperty(scrollBody.element, 'scrollHeight', { value: 900, configurable: true })
    Object.defineProperty(scrollBody.element, 'clientHeight', { value: 420, configurable: true })
    Object.defineProperty(scrollBody.element, 'scrollTop', { value: 120, writable: true, configurable: true })
    await scrollBody.trigger('scroll')
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[data-testid="recap-scroll-wrap"]').classes()).toContain('has-top-fade')
    expect(wrapper.get('[data-testid="recap-scroll-wrap"]').classes()).toContain('has-bottom-fade')

    // 非空态主按钮文案为「一键存为复盘小记」
    expect(wrapper.get('[data-testid="recap-save-note-btn"]').text()).toContain('一键存为复盘小记')

    // 待办默认展示前 5 条，点击展开后显示 6 条
    expect(wrapper.findAll('[data-testid="recap-section-tasks"] .recap-list-item')).toHaveLength(5)
    await wrapper.get('[data-testid="recap-tasks-expand-btn"]').trigger('click')
    expect(wrapper.findAll('[data-testid="recap-section-tasks"] .recap-list-item')).toHaveLength(6)

    // 切换本周
    await wrapper.get('[data-testid="recap-period-week"]').trigger('click')
    expect(wrapper.get('[data-testid="recap-range-label"]').text()).toContain('2026-W53')
    expect(wrapper.get('[data-testid="recap-kpi-bar"]').text()).toContain('读 3.0h')

    // ① 一键存为复盘小记 + toast「去查看」直达
    const addNoteSpy = vi.spyOn(data, 'addNote')
    await wrapper.get('[data-testid="recap-save-note-btn"]').trigger('click')
    await flushPromises()
    expect(addNoteSpy).toHaveBeenCalledOnce()
    const savedToast = useToastHost().items.find((item) => item.text.includes('已存为复盘小记'))
    expect(savedToast?.action?.label).toBe('去查看')
    await runToastAction(savedToast!.id)
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/notes')
    expect(typeof router.currentRoute.value.query.note).toBe('string')

    // 重新打开检验 ② 发到自我对话 + ③ 复制纯文本
    recap.openModal('today')
    await flushPromises()
    await wrapper.get('[data-testid="recap-send-self-btn"]').trigger('click')
    await flushPromises()
    expect(ensureSelfRoom).toHaveBeenCalledOnce()
    expect(sendConversationMessage).toHaveBeenCalledWith(
      'room-self-1',
      expect.objectContaining({ body: expect.stringContaining('2026-12-30 今日个人复盘') }),
    )

    await wrapper.get('[data-testid="recap-copy-text-btn"]').trigger('click')
    await flushPromises()
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('2026-12-30 今日个人复盘'))
  })

  it('单源失败独立降级、未绑定与 0 记录优雅收折空态，且自我对话失败时友好降级引导复制', async () => {
    const data = useDataStore()
    data.apiLive = false
    const weread = useWeReadStore()
    weread.reset()
    vi.mocked(fetchVoiceRecordings).mockRejectedValueOnce(new Error('录音服务暂时不可用'))
    vi.mocked(ensureSelfRoom).mockRejectedValueOnce(new Error('no self room'))
    const conv = useConversations()
    conv.state = { ...conv.state, rooms: [] }

    const router = makeRouter()
    const wrapper = mount(PersonalRecapModal, {
      global: { plugins: [router], stubs: { teleport: true } },
    })
    wrappers.push(wrapper)

    usePersonalRecap().openModal('today')
    await flushPromises()

    expect(wrapper.find('[data-testid="recap-degraded-banner"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="recap-section-weread"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="recap-section-autoevolve"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="recap-empty-state"]').exists()).toBe(true)

    // 全零空态：KPI 零值降权（is-zero）、底栏主按钮为「新建空白复盘小记」且次按钮柔化（.recap-footer.is-empty）
    expect(wrapper.get('[data-testid="recap-kpi-tasks"]').classes()).toContain('is-zero')
    expect(wrapper.get('[data-testid="recap-kpi-writings"]').classes()).toContain('is-zero')
    expect(wrapper.get('[data-testid="recap-kpi-reading"]').classes()).toContain('is-zero')
    expect(wrapper.get('[data-testid="recap-kpi-deliveries"]').classes()).toContain('is-zero')
    expect(wrapper.get('.recap-footer').classes()).toContain('is-empty')
    expect(wrapper.get('[data-testid="recap-save-note-btn"]').text()).toContain('新建空白复盘小记')

    const addNoteSpy = vi.spyOn(data, 'addNote')
    await wrapper.get('[data-testid="recap-save-note-btn"]').trigger('click')
    await flushPromises()
    expect(addNoteSpy).toHaveBeenCalledOnce()

    await wrapper.get('[data-testid="recap-send-self-btn"]').trigger('click')
    await flushPromises()
    const fallbackToast = useToastHost().items.find((item) => item.text.includes('暂未定位到自我对话'))
    expect(fallbackToast?.action?.label).toBe('复制纯文本')
  })

  it('关闭态挂载与 store 变更时 0 次调用 buildPersonalRecap，打开后恢复计算、关闭后自动断开追踪', async () => {
    const buildSpy = vi.spyOn(personalRecapUtils, 'buildPersonalRecap')
    const data = useDataStore()
    data.apiLive = false
    data.kbs = [
      { id: 'kb-notes', name: '小记', icon: 'ri-quill-pen-line', color: '#4358d6', project: null, desc: '', folders: [{ id: 'f-notes', name: '默认', docs: [] }], notes: true },
    ]

    const router = makeRouter()
    const wrapper = mount(PersonalRecapModal, {
      global: { plugins: [router], stubs: { teleport: true } },
    })
    wrappers.push(wrapper)
    await flushPromises()

    // 关闭态首次挂载：0 次调用
    expect(buildSpy).toHaveBeenCalledTimes(0)

    // 关闭态频繁变更 tasks / docs / kbs：仍为 0 次调用
    data.tasks.push({
      id: 't-closed-1',
      title: '关闭态新增已完成待办',
      project: 'p1',
      status: '已完成',
      pr: 'P1',
      owner: 'u1',
      parts: [],
      due: '2026-12-30',
      desc: '',
      steps: [],
      subs: [],
      files: [],
      docs: [],
      linkTasks: [],
      comments: [],
      custom: [],
      activity: [],
      completedAt: '2026-12-30T15:00:00+08:00',
    })
    data.docs['d-closed-1'] = {
      id: 'd-closed-1',
      title: '关闭态新增小记',
      author: 'u1',
      created: '2026-12-30T16:00:00+08:00',
      updated: '2026-12-30T16:00:00+08:00',
      links: [],
      blocks: [],
      backlinks: [],
      kbId: 'kb-notes',
    }
    await wrapper.vm.$nextTick()
    await flushPromises()
    expect(buildSpy).toHaveBeenCalledTimes(0)

    // 打开弹窗：正常触发计算并渲染最新数据
    const recap = usePersonalRecap()
    recap.openModal('today')
    await flushPromises()
    expect(buildSpy.mock.calls.length).toBeGreaterThan(0)
    expect(wrapper.get('[data-testid="recap-kpi-bar"]').text()).toContain('完成 1 项待办')
    expect(wrapper.get('[data-testid="recap-kpi-bar"]').text()).toContain('记 1 篇沉淀')

    // 关闭弹窗后再变更 store：不再触发 buildPersonalRecap
    recap.closeModal()
    await wrapper.vm.$nextTick()
    await flushPromises()
    const callsAfterClose = buildSpy.mock.calls.length

    data.tasks.push({
      id: 't-closed-2',
      title: '关闭后再次新增待办',
      project: 'p1',
      status: '已完成',
      pr: 'P2',
      owner: 'u1',
      parts: [],
      due: '2026-12-30',
      desc: '',
      steps: [],
      subs: [],
      files: [],
      docs: [],
      linkTasks: [],
      comments: [],
      custom: [],
      activity: [],
      completedAt: '2026-12-30T17:00:00+08:00',
    })
    data.docs['d-closed-2'] = {
      id: 'd-closed-2',
      title: '关闭后再次新增小记',
      author: 'u1',
      created: '2026-12-30T17:30:00+08:00',
      updated: '2026-12-30T17:30:00+08:00',
      links: [],
      blocks: [],
      backlinks: [],
      kbId: 'kb-notes',
    }
    await wrapper.vm.$nextTick()
    await flushPromises()
    expect(buildSpy).toHaveBeenCalledTimes(callsAfterClose)
  })
})
