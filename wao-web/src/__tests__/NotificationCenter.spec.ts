import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createPinia } from 'pinia'
import { useDataStore } from '@/stores/data'
import { useUiStore } from '@/stores/ui'
import type { Task } from '@/types'
import NotificationCenter from '@/components/notifications/NotificationCenter.vue'
import type { NotificationCenterSnapshot } from '@/api/notificationCenter'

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

async function mounted() {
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
    ],
  })
  await router.push('/')
  await router.isReady()
  const pinia = createPinia()
  return {
    router,
    pinia,
    wrapper: mount(NotificationCenter, {
      global: { plugins: [router, pinia], stubs: { Teleport: true } },
    }),
  }
}

describe('通知中心', () => {
  beforeEach(() => {
    api.fetch.mockReset().mockResolvedValue(sample)
    api.markRead.mockReset().mockResolvedValue('2026-08-28T10:01:00+08:00')
    api.resetEtag.mockReset()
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

  it('Escape 可关闭已经就位的抽屉', async () => {
    const { wrapper } = await mounted()
    await flushPromises()
    await wrapper.find('.notification-trigger').trigger('click')
    await flushPromises()
    expect(wrapper.find('[role="dialog"]').exists()).toBe(true)

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
    wrapper.unmount()
  })
})
