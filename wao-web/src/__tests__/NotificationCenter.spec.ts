import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createPinia } from 'pinia'
import { useDataStore } from '@/stores/data'
import { useUiStore } from '@/stores/ui'
import { useConversations } from '@/stores/conversations'
import type { Task } from '@/types'
import NotificationCenter from '@/components/notifications/NotificationCenter.vue'
import type { NotificationCenterSnapshot } from '@/api/notificationCenter'
import { __resetOrcaHubForTest, orcaShortcutLabel } from '@/composables/useOrcaHub'
import type { OrcaNeedsYouSnapshot } from '@/utils/desktopHost'

const api = vi.hoisted(() => ({
  fetch: vi.fn(),
  markRead: vi.fn(),
  resetEtag: vi.fn(),
}))

vi.mock('@/api/notificationCenter', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/notificationCenter')>()
  return {
    ...actual,
    fetchNotificationCenter: api.fetch,
    markNotificationCenterRead: api.markRead,
    resetNotificationCenterEtag: api.resetEtag,
  }
})

const sample: NotificationCenterSnapshot = {
  unreadCount: 2,
  readAt: null,
  events: [
    {
      id: 'task-created:t1',
      type: 'TASK_CREATED',
      title: '建设通知中心',
      detail: '创建了任务',
      actorName: '娃哥',
      occurredAt: '2026-08-28T10:00:00+08:00',
      targetPath: '/projects/p1?task=t1',
      severity: 'INFO',
    },
    {
      id: 'login:l1',
      type: 'LOGIN',
      title: '娃弟登录了 WAO',
      detail: '通过飞书登录',
      actorName: '娃弟',
      occurredAt: '2026-08-28T09:00:00+08:00',
      targetPath: null,
      severity: 'INFO',
    },
  ],
  loginUsage: [
    {
      memberId: 'wg',
      memberName: '娃哥',
      color: '#4358D6',
      count7Days: 3,
      count30Days: 8,
      lastLoginAt: '2026-08-28T10:00:00+08:00',
    },
    {
      memberId: 'wd',
      memberName: '娃弟',
      color: '#2C8A5B',
      count7Days: 0,
      count30Days: 0,
      lastLoginAt: null,
    },
  ],
}

async function mounted(props: Record<string, unknown> = {}) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { template: '<div />' } },
      { name: 'project', path: '/projects/:id', component: { template: '<div />' } },
      { path: '/todo', component: { template: '<div />' } },
      { path: '/dashboard', component: { template: '<div />' } },
      { path: '/system-reports', component: { template: '<div />' } },
      { path: '/request-monitoring', component: { template: '<div />' } },
      { path: '/settings', component: { template: '<div />' } },
      { path: '/features', component: { template: '<div />' } },
      { path: '/communication', component: { template: '<div />' } },
    ],
  })
  await router.push('/')
  await router.isReady()
  const pinia = createPinia()
  return {
    router,
    pinia,
    wrapper: mount(NotificationCenter, {
      props,
      global: { plugins: [router, pinia], stubs: { Teleport: true } },
    }),
  }
}

describe('通知中心', () => {
  beforeEach(() => {
    __resetOrcaHubForTest()
    delete window.waoOrcaBridge
    api.fetch.mockReset().mockResolvedValue(sample)
    api.markRead.mockReset().mockResolvedValue('2026-08-28T10:01:00+08:00')
    api.resetEtag.mockReset()
  })

  afterEach(() => {
    __resetOrcaHubForTest()
    delete window.waoOrcaBridge
  })

  it('后台读取真实未读数，打开后支持全部/未读筛选并可一键全部已读', async () => {
    const { wrapper } = await mounted()
    await flushPromises()

    expect(wrapper.find('.notification-badge').text()).toBe('2')
    await wrapper.find('.notification-trigger').trigger('click')
    await flushPromises()

    expect(wrapper.find('[role="dialog"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('建设通知中心')
    expect(wrapper.text()).toContain('娃哥 · 创建了任务')
    expect(wrapper.text()).toContain('娃弟登录了 WAO')
    expect(wrapper.findAll('.event-row.unread')).toHaveLength(2)

    await wrapper.find('.mark-all-btn').trigger('click')
    await flushPromises()
    expect(api.markRead).toHaveBeenCalledOnce()
    expect(wrapper.find('.notification-badge').exists()).toBe(false)
    wrapper.unmount()
  })

  it('成员使用显示 7/30 天真实次数，并明确没有历史记录的边界', async () => {
    const { wrapper } = await mounted()
    await flushPromises()
    await wrapper.find('.notification-trigger').trigger('click')
    await flushPromises()
    await wrapper.findAll('.feed-footer button').find((btn) => btn.text().includes('成员使用'))!.trigger('click')

    const rows = wrapper.findAll('.usage-row')
    expect(rows[0]!.text()).toContain('娃哥')
    expect(rows[0]!.text()).toContain('3近 7 天')
    expect(rows[0]!.text()).toContain('8近 30 天')
    expect(rows[1]!.text()).toContain('尚未记录')
    expect(wrapper.text()).toContain('历史次数不会推测补齐')

    await wrapper.get('.back-btn').trigger('click')
    expect(wrapper.findAll('.event-row')).toHaveLength(2)
    wrapper.unmount()
  })

  it('读取失败时不伪造内容，并可原地重试恢复', async () => {
    api.fetch
      .mockReset()
      .mockRejectedValueOnce(new Error('网络暂时不可用'))
      .mockRejectedValueOnce(new Error('网络暂时不可用'))
      .mockResolvedValue(sample)
    const { wrapper } = await mounted()
    await flushPromises()

    await wrapper.find('.notification-trigger').trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('通知暂时不可用')
    expect(wrapper.text()).toContain('网络暂时不可用')
    await wrapper.find('.feed-state.error button').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('建设通知中心')
    wrapper.unmount()
  })

  it('统计入口沿用现有路由，点击通知条目跳转并标记已读', async () => {
    const { wrapper, router } = await mounted()
    await flushPromises()
    await wrapper.find('.notification-trigger').trigger('click')
    await flushPromises()

    await wrapper.findAll('.feed-footer button').find((btn) => btn.text().includes('AI 统计'))!.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/dashboard')

    await wrapper.find('.notification-trigger').trigger('click')
    await flushPromises()
    await wrapper.find('.event-row.clickable').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/projects/p1?task=t1')
    expect(wrapper.find('.notification-badge').text()).toBe('1')
    wrapper.unmount()
  })

  it('同一任务提醒可重复打开已关闭详情，且不读取或打开不可访问任务', async () => {
    api.fetch.mockResolvedValue({
      ...sample,
      events: [{ ...sample.events[0]!, id: 'routine:task', type: 'INTERNAL', targetPath: '/todo?task=t1' }],
    })
    const { wrapper, router, pinia } = await mounted()
    const data = useDataStore(pinia)
    const ui = useUiStore(pinia)
    data.tasks = [{ id: 't1', title: '本人任务' } as Task]
    const hydrate = vi.spyOn(data, 'hydrate')
    await router.push('/todo?task=t1')
    for (let attempt = 0; attempt < 2; attempt++) {
      ui.closeTask()
      await wrapper.get('.notification-trigger').trigger('click')
      await flushPromises()
      await wrapper.get('.event-row.clickable').trigger('click')
      await flushPromises()
      expect(ui.openTaskId).toBe('t1')
      expect(router.currentRoute.value.fullPath).toBe('/todo?task=t1')
    }
    ui.closeTask()
    data.tasks = []
    await wrapper.get('.notification-trigger').trigger('click')
    await flushPromises()
    await wrapper.get('.event-row.clickable').trigger('click')
    await flushPromises()
    expect(ui.openTaskId).toBeNull()
    expect(hydrate).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('从同一清单再次点击子任务提醒会重开子任务', async () => {
    const path = '/projects/p1?task=t1&sub=s1'
    api.fetch.mockResolvedValue({ ...sample, events: [{ ...sample.events[0]!, targetPath: path }] })
    const { wrapper, router, pinia } = await mounted()
    router.addRoute({
      path: '/projects/:id',
      name: 'project',
      redirect: (to) => ({ path: '/todo', query: { ...to.query, list: 'p1' } }),
    })
    useDataStore(pinia).tasks = [{ id: 't1', title: '已有任务' } as Task]
    const targetPath = '/todo?task=t1&sub=s1&list=p1'
    await router.push(targetPath)
    await wrapper.get('.notification-trigger').trigger('click')
    await flushPromises()
    await wrapper.get('.event-row.clickable').trigger('click')
    await flushPromises()
    expect(useUiStore(pinia).openTaskSubId).toBe('s1')
    wrapper.unmount()
  })

  it('展示类型标识、摘要与相对时间，并可进入通知设置', async () => {
    const { wrapper, router } = await mounted()
    await flushPromises()
    await wrapper.find('.notification-trigger').trigger('click')
    await flushPromises()

    const row = wrapper.get('.event-row')
    expect(row.get('.event-type-tag').text()).toBe('新建任务')
    expect(row.get('.event-title').text()).toBe('建设通知中心')
    expect(row.get('.event-detail').text()).toBe('娃哥 · 创建了任务')

    await wrapper.get('[aria-label="打开通知设置"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/settings?tab=notifications')
    wrapper.unmount()
  })

  it('后续刷新走 ETag 条件请求，304 保留已有列表且不报错', async () => {
    api.fetch.mockReset().mockResolvedValueOnce(sample).mockResolvedValueOnce(null)
    const { wrapper } = await mounted()
    await flushPromises()
    expect(api.fetch).toHaveBeenNthCalledWith(1, false)

    await wrapper.find('.notification-trigger').trigger('click')
    await flushPromises()
    expect(api.fetch).toHaveBeenNthCalledWith(2, true)
    expect(wrapper.text()).toContain('建设通知中心')
    expect(wrapper.find('.inline-error').exists()).toBe(false)
    wrapper.unmount()
  })

  it('Escape 与遮罩外部点击可关闭已经就位的抽屉', async () => {
    const { wrapper } = await mounted()
    await flushPromises()
    await wrapper.find('.notification-trigger').trigger('click')
    await flushPromises()
    expect(wrapper.find('[role="dialog"]').exists()).toBe(true)

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)

    await wrapper.find('.notification-trigger').trigger('click')
    await flushPromises()
    await wrapper.find('.notification-mask').trigger('click')
    await flushPromises()
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('纯浏览器无 waoOrcaBridge 时平滑隐藏 Orca 区块，零空壳零报错，支持 2 Tab 与底栏权限显隐', async () => {
    const { wrapper } = await mounted({
      hasUpdate: true,
      showAiStats: true,
      showRequestMonitoring: false,
      showMemberUsage: true,
    })
    await flushPromises()

    await wrapper.find('.notification-trigger').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="orca-hub-bucket"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('通知与动态')
    expect(wrapper.text()).toContain('动态与通知')
    expect(wrapper.text()).toContain('更新')

    const footerButtons = wrapper.findAll('.feed-footer button').map((b) => b.text())
    expect(footerButtons).toContain('AI 统计')
    expect(footerButtons).toContain('成员使用')
    expect(footerButtons).not.toContain('请求监控')

    // 标为全部已读后降级到 P4（有更新轻点），切到「更新」Tab 后自动清除 P4 轻点回到 P5
    await wrapper.find('.mark-all-btn').trigger('click')
    await flushPromises()
    expect(wrapper.get('.notification-trigger').attributes('data-bell-priority')).toBe('P4')
    expect(wrapper.find('[data-testid="bell-dot-p4"]').exists()).toBe(true)

    const updatesTab = wrapper.findAll('[role="tab"]').find((b) => b.text().includes('更新'))!
    await updatesTab.trigger('click')
    await flushPromises()
    expect(wrapper.get('.notification-trigger').attributes('data-bell-priority')).toBe('P5')
    expect(wrapper.find('[data-testid="bell-dot-p4"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('桌面端桥接接入 5 级互斥角标：P1 待决暖琥珀置顶卡、P2 工作中蓝点、0 待决全空闲 1 行折叠展开', async () => {
    const now = Date.now()
    const openBot = vi.fn().mockResolvedValue(true)
    const p1Snapshot: OrcaNeedsYouSnapshot = {
      installed: true,
      running: true,
      updatedAt: now,
      worktreesUpdatedAt: now,
      needsYouCount: 2,
      workingCount: 1,
      items: [
        {
          uid: 'u-1',
          number: 9,
          botId: 'bot-1',
          botName: 'WAO-研发负责人（24h）',
          title: '确认 **通知中心** 合并方案',
          status: 'needs_you',
          lastEventId: 'e1',
          questionEventId: 'e1',
          questionGist: '采用方案 A 智能置顶分桶',
          questionText: '采用方案 A 智能置顶分桶',
          decisions: [
            {
              question: '确认采用方案 A？',
              multi: false,
              replies: [
                { label: '同意方案 A（首推）', recommended: true },
                { label: '常规方案 B', recommended: true },
              ],
            },
          ],
          lastActivityAt: now - 60_000,
          createdAt: now - 60_000,
          updatedAt: now - 60_000,
          dedupeKey: 'u-1:e1',
        },
      ],
      bots: [
        {
          id: 'bot-1',
          name: 'WAO-研发负责人（24h）',
          agent: 'antigravity',
          paused: false,
          specialty: '研发',
          needsYouCount: 2,
          working: true,
          state: 'working',
          unread: true,
          lastSummary: '执行 `L3` 前端精雕',
          lastActivityAt: now - 10_000,
        },
      ],
    }

    const triggerNeedsYou = vi.fn().mockResolvedValue({ action: 'picker', count: 2 })
    window.waoOrcaBridge = {
      listBots: vi.fn(),
      send: vi.fn(),
      openBot,
      triggerNeedsYou,
      getNeedsYouSnapshot: vi.fn().mockResolvedValue(p1Snapshot),
    }

    const { wrapper } = await mounted()
    await flushPromises()

    // P1：暖琥珀数字角标 + 平台感知快捷键 Tooltip
    const trigger = wrapper.get('.notification-trigger')
    expect(trigger.attributes('data-bell-priority')).toBe('P1')
    expect(trigger.attributes('title')).toBe(`Orca 有 2 条待决定（${orcaShortcutLabel()} 直达）`)
    expect(wrapper.get('[data-testid="bell-badge-p1"]').text()).toBe('2')

    await trigger.trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="orca-decision-card"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('确认 通知中心 合并方案')
    // P2-3：已含「首推」不再重复拼接「· 推荐」，未含推荐字样才补「· 推荐」
    const optionTexts = wrapper.findAll('.orca-option-chip').map((n) => n.text())
    expect(optionTexts).toEqual(['同意方案 A（首推）', '常规方案 B · 推荐'])

    // P1-4：待决总数(2) > 已渲染卡片数(1) 时展示超额兜底入口并可点击唤起 triggerNeedsYou
    const overflowBtn = wrapper.get('[data-testid="orca-decision-overflow"]')
    expect(overflowBtn.text()).toContain('还有 1 条待决定 · 去 Orca 查看全部')
    await overflowBtn.trigger('click')
    await flushPromises()
    expect(triggerNeedsYou).toHaveBeenCalledOnce()

    await wrapper.get('.orca-primary-btn').trigger('click')
    await flushPromises()
    expect(openBot).toHaveBeenCalledWith({ botId: 'bot-1', botItem: 9 })

    // 推送 P2：0 待决 + 1 Bot 工作中
    window.dispatchEvent(
      new CustomEvent('wao-orca-needs-you-updated', {
        detail: {
          ...p1Snapshot,
          needsYouCount: 0,
          workingCount: 1,
          items: [],
        },
      }),
    )
    await flushPromises()
    expect(trigger.attributes('data-bell-priority')).toBe('P2')
    expect(trigger.attributes('title')).toBe('1 个 Orca Bot 正在执行')
    expect(wrapper.find('[data-testid="bell-dot-p2"]').exists()).toBe(true)

    // 推送全空闲：自动收折为 1 行轻态条，点击可平滑展开 Bot 列表
    window.dispatchEvent(
      new CustomEvent('wao-orca-needs-you-updated', {
        detail: {
          ...p1Snapshot,
          needsYouCount: 0,
          workingCount: 0,
          items: [],
          bots: [{ ...p1Snapshot.bots[0]!, working: false, state: 'idle', unread: false, needsYouCount: 0 }],
        },
      }),
    )
    await flushPromises()
    expect(trigger.attributes('data-bell-priority')).toBe('P3')
    expect(wrapper.find('[data-testid="orca-idle-collapsed"]').exists()).toBe(true)
    const toggleBtn = wrapper.get('[data-testid="orca-idle-toggle"]')
    expect(toggleBtn.attributes('aria-expanded')).toBe('false')
    expect(toggleBtn.text()).toContain('Orca 空闲 · 全部已处理')

    await toggleBtn.trigger('click')
    await flushPromises()
    expect(toggleBtn.attributes('aria-expanded')).toBe('true')
    await wrapper.get('#orca-idle-bot-drawer .orca-mini-btn').trigger('click')
    expect(openBot).toHaveBeenCalledWith({ botId: 'bot-1' })

    wrapper.unmount()
  })

  it('0 系统未读但有未读会话消息时，铃铛与动态与通知 Tab 同步展示 P3 数字角标', async () => {
    api.fetch.mockResolvedValue({ ...sample, unreadCount: 0 })
    const { wrapper, pinia } = await mounted()
    const chats = useConversations(pinia)
    chats.state = {
      ...chats.state,
      rooms: [
        { id: 'r1', unread: 4, muted: false } as ReturnType<typeof useConversations>['state']['rooms'][number],
      ],
    }
    await flushPromises()

    const trigger = wrapper.get('.notification-trigger')
    expect(trigger.attributes('data-bell-priority')).toBe('P3')
    expect(wrapper.get('[data-testid="bell-badge-p3"]').text()).toBe('4')

    await trigger.trigger('click')
    await flushPromises()
    const mainTab = wrapper.findAll('[role="tab"]').find((b) => b.text().includes('动态与通知'))!
    expect(mainTab.get('.tab-count').text()).toBe('4')
    wrapper.unmount()
  })

  it('窄窗折行样式核验：NotificationCenter 与 OrcaHubBucket 具备换行与防横向溢出规则', () => {
    const ncSource = readFileSync(
      resolve(process.cwd(), 'src/components/notifications/NotificationCenter.vue'),
      'utf8',
    )
    const orcaSource = readFileSync(
      resolve(process.cwd(), 'src/components/notifications/OrcaHubBucket.vue'),
      'utf8',
    )
    expect(ncSource).toMatch(/\.notification-panel\s*\{[\s\S]*width:\s*min\(420px,\s*calc\(100vw - 16px\)\)/)
    expect(ncSource).toMatch(/\.feed-footer\s*\{[\s\S]*flex-wrap:\s*wrap/)
    expect(ncSource).toMatch(/@media \(max-width: 560px\)\s*\{\s*\.notification-panel\s*\{[\s\S]*width:\s*100%/)

    expect(orcaSource).toMatch(/\.orca-hub-topbar\s*\{[\s\S]*flex-wrap:\s*wrap/)
    expect(orcaSource).toMatch(/\.orca-bucket-head\s*\{[\s\S]*flex-wrap:\s*wrap/)
    expect(orcaSource).toMatch(/\.orca-decision-top\s*\{[\s\S]*flex-wrap:\s*wrap/)
    expect(orcaSource).toMatch(/\.orca-bot-top\s*\{[\s\S]*flex-wrap:\s*wrap/)
    expect(orcaSource).toMatch(/\.orca-decision-title\s*\{[\s\S]*overflow-wrap:\s*anywhere/)
    expect(orcaSource).toMatch(/\.orca-decision-gist\s*\{[\s\S]*overflow-wrap:\s*anywhere/)
  })
})
