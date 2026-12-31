import { defineComponent } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import GlobalToolsMenu from '@/components/nav/GlobalToolsMenu.vue'
import { useConversations } from '@/stores/conversations'
import { __resetOrcaHubForTest } from '@/composables/useOrcaHub'
import type { NotificationCenterSnapshot } from '@/api/notificationCenter'

const api = vi.hoisted(() => ({
  fetch: vi.fn<() => Promise<NotificationCenterSnapshot>>(),
  markRead: vi.fn<() => Promise<string>>(),
}))

const historyLoader = vi.hoisted(() => ({
  loadReleaseHistory: vi.fn(),
}))

vi.mock('@/api/notificationCenter', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/notificationCenter')>()
  return {
    ...actual,
    fetchNotificationCenter: api.fetch,
    markNotificationCenterRead: api.markRead,
  }
})

vi.mock('@/data/featureCatalog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/data/featureCatalog')>()
  return {
    ...actual,
    loadReleaseHistory: () => historyLoader.loadReleaseHistory(),
  }
})

const sampleSnapshot: NotificationCenterSnapshot = {
  unreadCount: 2,
  readAt: '2026-12-19T08:00:00+08:00',
  events: [
    {
      id: 'task:1',
      type: 'TASK_CREATED',
      title: '完成铃铛通知面板重构',
      detail: '指派给你',
      actorName: '娃哥',
      occurredAt: '2026-12-19T10:30:00+08:00',
      targetPath: '/todo?task=t1',
      severity: 'INFO',
    },
    {
      id: 'ai:1',
      type: 'AI_RUN',
      title: '小记整理完成',
      detail: '生成 3 条摘要',
      actorName: null,
      occurredAt: '2026-12-19T09:15:00+08:00',
      targetPath: '/notes',
      severity: 'SUCCESS',
    },
    {
      id: 'login:1',
      type: 'LOGIN',
      title: '娃弟登录了 WAO',
      detail: '通过飞书登录',
      actorName: '娃弟',
      occurredAt: '2026-12-19T07:00:00+08:00',
      targetPath: null,
      severity: 'INFO',
    },
  ],
  loginUsage: [],
}

describe('左下角铃铛通知中心直达面板', () => {
  beforeEach(() => {
    localStorage.clear()
    __resetOrcaHubForTest()
    delete window.waoOrcaBridge
    setActivePinia(createPinia())
    api.fetch.mockReset().mockResolvedValue(sampleSnapshot)
    api.markRead.mockReset().mockResolvedValue('2026-12-19T11:00:00+08:00')
    historyLoader.loadReleaseHistory.mockReset().mockResolvedValue([])
  })

  afterEach(() => {
    __resetOrcaHubForTest()
    delete window.waoOrcaBridge
  })

  it('点击小铃铛一次直达通知面板，支持筛选、全部已读、跳转以及切换到更新标签页', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: { template: '<div />' } },
        { path: '/todo', component: { template: '<div />' } },
        { path: '/notes', component: { template: '<div />' } },
        { path: '/communication', component: { template: '<div />' } },
        { path: '/settings', component: { template: '<div />' } },
        { path: '/features', component: { template: '<div />' } },
      ],
    })
    await router.push('/')
    await router.isReady()

    const UpdateStub = defineComponent({
      emits: ['available-change', 'updated-change', 'arrival-change', 'opened'],
      template: '<span />',
    })

    const wrapper = mount(GlobalToolsMenu, {
      attachTo: document.body,
      global: {
        plugins: [router],
        stubs: { VersionUpdateNotice: UpdateStub },
      },
    })
    await flushPromises()

    // 未打开更新页签时不提前拉取历史更新 chunk
    expect(historyLoader.loadReleaseHistory).not.toHaveBeenCalled()

    const trigger = wrapper.get('.tools-trigger')
    expect(trigger.attributes('data-desktop-action')).toBe('notifications')
    expect(trigger.attributes('data-bell-priority')).toBe('P3')
    expect(trigger.attributes('aria-label')).toContain('通知与动态')
    expect(wrapper.get('.notification-badge').text()).toBe('2')

    // 1 次点击直接打开通知中心，不再有旧“动态”中转菜单或截图/外观项
    await trigger.trigger('click')
    await flushPromises()
    const panel = document.body.querySelector<HTMLElement>('#notification-center-panel')!
    expect(panel).not.toBeNull()
    expect(panel.textContent).toContain('完成铃铛通知面板重构')
    expect(panel.textContent).not.toContain('屏幕截图')
    expect(panel.textContent).not.toContain('贴图剪贴板')
    expect(panel.textContent).not.toContain('外观与偏好')

    // 筛选未读仅展示 2 条未读，点击全部已读后清零
    const unreadFilter = [...panel.querySelectorAll<HTMLButtonElement>('.filter-pill')].find((btn) =>
      btn.textContent?.includes('未读'),
    )!
    unreadFilter.click()
    await flushPromises()
    expect(panel.querySelectorAll('.event-row')).toHaveLength(2)

    panel.querySelector<HTMLButtonElement>('.mark-all-btn')!.click()
    await flushPromises()
    expect(api.markRead).toHaveBeenCalledOnce()
    expect(wrapper.find('.notification-badge').exists()).toBe(false)
    expect(panel.textContent).toContain('已全部读完')

    // 更新状态同步到铃铛与「更新」Tab 提示点
    wrapper.findComponent(UpdateStub).vm.$emit('available-change', true)
    wrapper.findComponent(UpdateStub).vm.$emit('arrival-change', true)
    await flushPromises()
    expect(trigger.classes()).toContain('has-update')
    expect(trigger.classes()).toContain('update-arriving')
    expect(panel.querySelector('.tab-dot')).not.toBeNull()

    // 切换到「更新」标签页按需加载历史更新并自动清除更新未读轻点
    const updateTab = [...panel.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((btn) =>
      btn.textContent?.includes('更新'),
    )!
    updateTab.click()
    await flushPromises()
    expect(historyLoader.loadReleaseHistory).toHaveBeenCalledOnce()
    expect(panel.querySelector('.release-updates-tab')).not.toBeNull()
    expect(trigger.attributes('data-bell-priority')).toBe('P5')

    // 切回「消息动态」并测试未读消息快捷条
    const conversations = useConversations()
    conversations.state = {
      ...conversations.state,
      rooms: [
        { id: 'r1', unread: 3, muted: false } as ReturnType<typeof useConversations>['state']['rooms'][number],
      ],
    }
    const notifyTab = [...panel.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((btn) =>
      btn.textContent?.includes('消息动态'),
    )!
    notifyTab.click()
    await flushPromises()
    panel.querySelector<HTMLButtonElement>('.chat-unread-strip')!.click()
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/communication')
    expect(document.body.querySelector('#notification-center-panel')).toBeNull()
    wrapper.unmount()
    document.body.innerHTML = ''
  })

  it('点击通知条目直接跳转目标并标已读，按 Escape 关闭并恢复焦点', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: { template: '<div />' } },
        { path: '/todo', component: { template: '<div />' } },
        { path: '/notes', component: { template: '<div />' } },
        { path: '/settings', component: { template: '<div />' } },
      ],
    })
    await router.push('/')
    await router.isReady()

    const UpdateStub = defineComponent({
      emits: ['available-change', 'updated-change', 'arrival-change', 'opened'],
      template: '<span />',
    })

    const wrapper = mount(GlobalToolsMenu, {
      attachTo: document.body,
      global: {
        plugins: [router],
        stubs: { VersionUpdateNotice: UpdateStub },
      },
    })
    await flushPromises()

    await wrapper.get('.tools-trigger').trigger('click')
    await flushPromises()

    const firstRow = document.body.querySelector<HTMLButtonElement>('#notification-center-panel .event-row.clickable')!
    firstRow.click()
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/todo?task=t1')
    expect(document.body.querySelector('#notification-center-panel')).toBeNull()
    expect(wrapper.get('.notification-badge').text()).toBe('1')

    await wrapper.get('.tools-trigger').trigger('click')
    await flushPromises()
    expect(document.body.querySelector('#notification-center-panel')).not.toBeNull()

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(document.body.querySelector('#notification-center-panel')).toBeNull()
    expect(document.activeElement).toBe(wrapper.get('.tools-trigger').element)

    wrapper.unmount()
    document.body.innerHTML = ''
  })

  it('桌面端左下角抽屉仅展示 Needs you 待决卡与顶部全景/自进化入口，0 Bot 实时态行且 0 待决时零正文占位', async () => {
    const now = Date.now()
    window.waoOrcaBridge = {
      listBots: vi.fn(),
      send: vi.fn(),
      openBot: vi.fn().mockResolvedValue(true),
      triggerNeedsYou: vi.fn().mockResolvedValue({ action: 'picker', count: 1 }),
      getNeedsYouSnapshot: vi.fn().mockResolvedValue({
        installed: true,
        running: true,
        updatedAt: now,
        worktreesUpdatedAt: now,
        needsYouCount: 1,
        workingCount: 2,
        items: [
          {
            uid: 'g-1',
            number: 12,
            botId: 'bot-1',
            botName: 'WAO-研发负责人',
            environment: 'Home-Win32G',
            hostName: 'Home-Win32G',
            title: '确认发布窗口',
            status: 'needs_you',
            lastEventId: 'e-1',
            questionEventId: 'e-1',
            questionGist: '是否延后至 17:36 后合并',
            questionText: '是否延后至 17:36 后合并',
            decisions: [],
            lastActivityAt: now - 30_000,
            createdAt: now - 30_000,
            updatedAt: now - 30_000,
            dedupeKey: 'g-1:e-1',
          },
        ],
        bots: [
          {
            id: 'bot-1',
            name: 'WAO-研发负责人',
            agent: 'antigravity',
            paused: false,
            specialty: '研发',
            needsYouCount: 1,
            working: true,
            state: 'working',
            unread: true,
            workerCount: 2,
            lastSummary: '执行清理任务',
            lastActivityAt: now - 10_000,
          },
        ],
      }),
    }

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: { template: '<div />' } },
        { path: '/settings', component: { template: '<div />' } },
      ],
    })
    await router.push('/')
    await router.isReady()

    const UpdateStub = defineComponent({
      emits: ['available-change', 'updated-change', 'arrival-change', 'opened'],
      template: '<span />',
    })

    const wrapper = mount(GlobalToolsMenu, {
      attachTo: document.body,
      global: {
        plugins: [router],
        stubs: { VersionUpdateNotice: UpdateStub },
      },
    })
    await flushPromises()

    await wrapper.get('.tools-trigger').trigger('click')
    await flushPromises()

    const panel = document.body.querySelector<HTMLElement>('#notification-center-panel')!
    expect(panel).not.toBeNull()
    expect(panel.querySelectorAll('[data-testid="orca-decision-card"]')).toHaveLength(1)
    expect(panel.querySelectorAll('[data-testid="orca-bot-row"]')).toHaveLength(0)
    expect(panel.querySelector('[data-testid="orca-compact-bots"]')).toBeNull()
    expect(panel.querySelector('[data-testid="orca-bots-overflow-panorama"]')).toBeNull()
    expect(panel.querySelector('[data-testid="orca-panorama-entry"]')?.textContent).toContain('Orca 中心 / 全景拓扑')
    expect(panel.querySelector('[data-testid="orca-auto-evolve-pill"]')?.textContent).toContain('自进化')

    window.dispatchEvent(
      new CustomEvent('wao-orca-needs-you-updated', {
        detail: {
          installed: true,
          running: true,
          updatedAt: now + 1000,
          worktreesUpdatedAt: now + 1000,
          needsYouCount: 0,
          workingCount: 1,
          items: [],
          bots: [],
        },
      }),
    )
    await flushPromises()

    expect(panel.querySelector('[data-testid="orca-decisions-section"]')).toBeNull()
    expect(panel.querySelector('[data-testid="orca-decisions-empty"]')).toBeNull()
    expect(panel.querySelectorAll('[data-testid="orca-decision-card"]')).toHaveLength(0)
    expect(panel.querySelector('[data-testid="orca-panorama-entry"]')).not.toBeNull()
    expect(panel.querySelector('[data-testid="orca-auto-evolve-pill"]')).not.toBeNull()

    wrapper.unmount()
    document.body.innerHTML = ''
  })
})
