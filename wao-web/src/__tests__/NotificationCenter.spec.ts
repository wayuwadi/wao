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
import { __resetRegiaPanoramaSignalForTest, useRegiaPanoramaSignal } from '@/utils/regiaDeck'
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
    __resetRegiaPanoramaSignalForTest()
    delete window.waoOrcaBridge
    api.fetch.mockReset().mockResolvedValue(sample)
    api.markRead.mockReset().mockResolvedValue('2026-08-28T10:01:00+08:00')
    api.resetEtag.mockReset()
  })

  afterEach(() => {
    __resetOrcaHubForTest()
    __resetRegiaPanoramaSignalForTest()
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
    expect(wrapper.text()).toContain('消息动态')
    expect(wrapper.text()).toContain('版本更新')

    const footerButtons = wrapper.findAll('.feed-footer button').map((b) => b.text())
    expect(footerButtons).toContain('AI 统计')
    expect(footerButtons).toContain('成员使用')
    expect(footerButtons).not.toContain('请求监控')

    // 标为全部已读后降级到 P4（有更新轻点），切到「版本更新」Tab 后自动清除 P4 轻点回到 P5
    await wrapper.find('.mark-all-btn').trigger('click')
    await flushPromises()
    expect(wrapper.get('.notification-trigger').attributes('data-bell-priority')).toBe('P4')
    expect(wrapper.find('[data-testid="bell-dot-p4"]').exists()).toBe(true)

    const updatesTab = wrapper.findAll('[role="tab"]').find((b) => b.text().includes('版本更新'))!
    await updatesTab.trigger('click')
    await flushPromises()
    expect(wrapper.get('.notification-trigger').attributes('data-bell-priority')).toBe('P5')
    expect(wrapper.find('[data-testid="bell-dot-p4"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('桌面端 360px 决策中心：仅保留 Needs you 待决卡与顶部全景/自进化轻量入口，0 Bot 实时态行、0 折叠条、0 待决策时零正文占位', async () => {
    const now = Date.now()
    const openBot = vi.fn().mockResolvedValue(true)
    const p1Snapshot: OrcaNeedsYouSnapshot = {
      installed: true,
      running: true,
      updatedAt: now,
      worktreesUpdatedAt: now,
      needsYouCount: 2,
      workingCount: 2,
      items: [
        {
          uid: 'u-1',
          number: 9,
          botId: 'bot-1',
          botName: 'WAO-研发负责人（24h）',
          environment: 'Home-Win32G',
          hostName: 'Home-Win32G',
          title: '确认 **决策中心** 合并方案',
          status: 'needs_you',
          lastEventId: 'e1',
          questionEventId: 'e1',
          questionGist: '采用方案 A 两层融合',
          questionText: '采用方案 A 两层融合',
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
          workerCount: 2,
          hostName: 'Home-Win32G',
          lastSummary: '执行 `L3` 前端精雕',
          lastActivityAt: now - 10_000,
        },
        {
          id: 'bot-2',
          name: '设计经理-达芬奇',
          agent: 'codex',
          paused: false,
          specialty: '设计',
          needsYouCount: 0,
          working: true,
          state: 'working',
          unread: false,
          workerCount: 1,
          lastSummary: '视觉验收 4 张 @2x 截图',
          lastActivityAt: now - 20_000,
        },
        {
          id: 'bot-3',
          name: '产品经理-乔布斯',
          agent: 'claude',
          paused: false,
          specialty: '产品',
          needsYouCount: 0,
          working: false,
          state: 'idle',
          unread: false,
          workerCount: 0,
          lastSummary: 'PRD 定稿',
          lastActivityAt: now - 30_000,
        },
        {
          id: 'bot-4',
          name: '发布助手',
          agent: 'codex',
          paused: false,
          specialty: '发布',
          needsYouCount: 0,
          working: false,
          state: 'idle',
          unread: false,
          workerCount: 0,
          lastSummary: '待命',
          lastActivityAt: now - 40_000,
        },
        {
          id: 'bot-5',
          name: '第 5 个 Bot（超出 4 行）',
          agent: 'codex',
          paused: false,
          specialty: '备份',
          needsYouCount: 0,
          working: false,
          state: 'idle',
          unread: false,
          workerCount: 0,
          lastSummary: '折叠进全景监控',
          lastActivityAt: now - 50_000,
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

    // 顶栏 1 行摘要 + 底部分段 3 标签
    const summaryBar = wrapper.get('[data-testid="nc-summary-bar"]')
    expect(summaryBar.text()).toContain('待决定 2')
    expect(summaryBar.text()).toContain('工作中 2')
    expect(summaryBar.text()).toContain('Worker 3')
    expect(summaryBar.text()).toContain('全景监控 ↗')

    const bottomTabs = wrapper.get('[data-testid="nc-bottom-tabs"]').findAll('[role="tab"]').map((t) => t.text())
    expect(bottomTabs[0]).toContain('待我决定')
    expect(bottomTabs[1]).toContain('消息动态')
    expect(bottomTabs[2]).toContain('版本更新')

    // 顶部保留「Orca 中心 / 全景拓扑」与「✨ 自进化」轻量入口
    expect(wrapper.get('[data-testid="orca-panorama-entry"]').text()).toContain('Orca 中心 / 全景拓扑')
    expect(wrapper.get('[data-testid="orca-auto-evolve-pill"]').text()).toContain('自进化')

    // 待决卡片与选项去重
    expect(wrapper.find('[data-testid="orca-decision-card"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('Home-Win32G')
    expect(wrapper.text()).toContain('确认 决策中心 合并方案')
    const optionTexts = wrapper.findAll('.orca-option-chip').map((n) => n.text())
    expect(optionTexts).toEqual(['同意方案 A（首推）', '常规方案 B · 推荐'])

    // 抽屉内彻底移除 Bot 实时态行与空闲 Bot 折叠条
    expect(wrapper.findAll('[data-testid="orca-bot-row"]')).toHaveLength(0)
    expect(wrapper.find('[data-testid="orca-compact-bots"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="orca-bots-overflow-panorama"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('Bot 实时态')
    expect(wrapper.text()).not.toContain('空闲 Bot')

    // 超额待决兜底入口
    const overflowBtn = wrapper.get('[data-testid="orca-decision-overflow"]')
    expect(overflowBtn.text()).toContain('还有 1 条待决定 · 去 Orca 查看全部')
    await overflowBtn.trigger('click')
    await flushPromises()
    expect(triggerNeedsYou).toHaveBeenCalledOnce()

    await wrapper.get('.orca-primary-btn').trigger('click')
    await flushPromises()
    expect(openBot).toHaveBeenCalledWith({ botId: 'bot-1', botItem: 9, environment: 'Home-Win32G' })

    // 推送 0 待决 + 工作中：零正文卡片占位，仅保留顶部「Orca 中心 / 全景拓扑」与「✨ 自进化」轻量入口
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
    expect(wrapper.find('[data-testid="orca-decisions-section"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="orca-decisions-empty"]').exists()).toBe(false)
    expect(wrapper.findAll('[data-testid="orca-decision-card"]')).toHaveLength(0)
    expect(wrapper.findAll('[data-testid="orca-bot-row"]')).toHaveLength(0)
    expect(wrapper.get('[data-testid="orca-panorama-entry"]').text()).toContain('Orca 中心 / 全景拓扑')
    expect(wrapper.get('[data-testid="orca-auto-evolve-pill"]').text()).toContain('自进化')

    // 点击顶部「Orca 中心 / 全景拓扑」轻量入口关闭抽屉并触发全景打开信号
    const panoramaSignal = useRegiaPanoramaSignal()
    const beforeSignal = panoramaSignal.value
    await wrapper.get('[data-testid="orca-panorama-entry"]').trigger('click')
    await flushPromises()
    expect(panoramaSignal.value).toBe(beforeSignal + 1)
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)

    wrapper.unmount()
  })

  it('0 系统未读但有未读会话消息时，铃铛与消息动态 Tab 同步展示 P3 数字角标', async () => {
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
    const mainTab = wrapper.findAll('[role="tab"]').find((b) => b.text().includes('消息动态'))!
    expect(mainTab.get('.tab-count').text()).toBe('4')
    wrapper.unmount()
  })

  it('窄窗折行与 360px 轻面板样式核验：NotificationCenter 与 OrcaHubBucket 具备防横向溢出规则', () => {
    const ncSource = readFileSync(
      resolve(process.cwd(), 'src/components/notifications/NotificationCenter.vue'),
      'utf8',
    )
    const orcaSource = readFileSync(
      resolve(process.cwd(), 'src/components/notifications/OrcaHubBucket.vue'),
      'utf8',
    )
    expect(ncSource).toMatch(/\.notification-panel\s*\{[\s\S]*width:\s*min\(360px,\s*calc\(100vw - 16px\)\)/)
    expect(ncSource).toMatch(/\.feed-footer\s*\{[\s\S]*flex-wrap:\s*wrap/)
    expect(ncSource).toMatch(/@media \(max-width: 560px\)\s*\{\s*\.notification-panel\s*\{[\s\S]*width:\s*100%/)

    expect(orcaSource).toMatch(/\.orca-quick-bar\s*\{[\s\S]*flex-wrap:\s*wrap/)
    expect(orcaSource).toMatch(/\.orca-section-head\s*\{[\s\S]*flex-wrap:\s*wrap/)
    expect(orcaSource).toMatch(/\.orca-decision-top\s*\{[\s\S]*flex-wrap:\s*wrap/)
    expect(orcaSource).toMatch(/\.orca-decision-title\s*\{[\s\S]*overflow-wrap:\s*anywhere/)
    expect(orcaSource).toMatch(/\.orca-decision-gist\s*\{[\s\S]*overflow-wrap:\s*anywhere/)
  })

  it('任务评论 @ 提醒保留 &comment= 参数直达评论位置，重复点击仍可重开任务抽屉', async () => {
    const commentPath = '/projects/p1?task=t1&comment=c-101'
    const subCommentPath = '/projects/p1?task=t1&sub=s1&comment=sc-202'
    api.fetch.mockResolvedValue({
      ...sample,
      events: [
        {
          ...sample.events[0]!,
          id: 'mention-comment:t1:1',
          type: 'INTERNAL',
          title: '性能优化',
          detail: '@娃弟 请看这条评论',
          targetPath: commentPath,
        },
        {
          ...sample.events[0]!,
          id: 'mention-sub-comment:t1:s1:1',
          type: 'INTERNAL',
          title: '性能优化',
          detail: '@娃弟 请看子任务评论',
          targetPath: subCommentPath,
        },
      ],
    })
    const { wrapper, router, pinia } = await mounted()
    const data = useDataStore(pinia)
    const ui = useUiStore(pinia)
    data.tasks = [{ id: 't1', title: '性能优化' } as Task]

    await flushPromises()
    await wrapper.get('.notification-trigger').trigger('click')
    await flushPromises()
    await wrapper.findAll('.event-row.clickable')[0]!.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe(commentPath)

    // 关闭抽屉后再次点击同一条带 &comment= 的通知可重开任务
    ui.closeTask()
    await wrapper.get('.notification-trigger').trigger('click')
    await flushPromises()
    await wrapper.findAll('.event-row.clickable')[0]!.trigger('click')
    await flushPromises()
    expect(ui.openTaskId).toBe('t1')
    expect(router.currentRoute.value.fullPath).toBe(commentPath)

    // 点击子任务评论 @ 提醒直达 &sub=s1&comment=sc-202
    await wrapper.get('.notification-trigger').trigger('click')
    await flushPromises()
    await wrapper.findAll('.event-row.clickable')[1]!.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe(subCommentPath)
    wrapper.unmount()
  })

  it('顶部未读会话条与聊天通知均直达 /communication 深链，并自动升级遗留 /?chat=1', async () => {
    api.fetch.mockResolvedValue({
      ...sample,
      unreadCount: 2,
      events: [
        {
          ...sample.events[0]!,
          id: 'mention-chat:im-42',
          type: 'INTERNAL',
          title: '聊天中有人 @ 你',
          detail: '@娃弟 请看这条消息',
          targetPath: '/communication?room=r-9&message=42',
        },
        {
          ...sample.events[0]!,
          id: 'mention-chat:legacy-1',
          type: 'INTERNAL',
          title: '聊天中有人 @ 你',
          detail: '@娃弟 历史共享聊通知',
          targetPath: '/?chat=1',
        },
      ],
    })
    const { wrapper, router, pinia } = await mounted()
    const chats = useConversations(pinia)
    chats.state = {
      ...chats.state,
      rooms: [
        {
          id: 'r-1',
          unread: 3,
          latestUnreadSeq: 56,
          muted: false,
          updatedAt: '2026-08-28T10:05:00+08:00',
        } as ReturnType<typeof useConversations>['state']['rooms'][number],
      ],
    }
    await flushPromises()

    // 1. 顶部未读条有精确 seq 时直达 /communication?room=r-1&message=56
    await wrapper.get('.notification-trigger').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="chat-unread-strip"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/communication?room=r-1&message=56')

    // 2. 无精确 seq（如手动标未读）时仅带 room，不附带非法 message
    chats.state = {
      ...chats.state,
      rooms: [
        {
          id: 'r-2',
          unread: 0,
          manualUnread: true,
          latestUnreadSeq: null,
          muted: false,
          updatedAt: '2026-08-28T10:06:00+08:00',
        } as ReturnType<typeof useConversations>['state']['rooms'][number],
      ],
    }
    await flushPromises()
    await wrapper.get('.notification-trigger').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="chat-unread-strip"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/communication?room=r-2')

    // 3. 点击新会话消息通知直达 /communication?room=r-9&message=42
    await wrapper.get('.notification-trigger').trigger('click')
    await flushPromises()
    await wrapper.findAll('.event-row.clickable')[0]!.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/communication?room=r-9&message=42')

    // 4. 点击历史遗留 /?chat=1 通知时自动升级为 /communication
    await wrapper.get('.notification-trigger').trigger('click')
    await flushPromises()
    await wrapper.findAll('.event-row.clickable')[1]!.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/communication')
    wrapper.unmount()
  })
})
