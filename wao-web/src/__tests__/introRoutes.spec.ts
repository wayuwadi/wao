import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { useSessionStore } from '@/stores/session'
import type { AuthSession } from '@/api/auth'

vi.mock('@/api/system', () => ({
  fetchPublicSiteInfo: vi.fn().mockResolvedValue({
    siteName: 'WAO',
    description: 'AI 原生工作与生活空间',
    icpNumber: '',
    icpUrl: '',
  }),
}))
vi.mock('@/layouts/AppLayout.vue', () => ({
  default: { name: 'AppLayout', template: '<div data-testid="app-layout-stub">workspace</div>' },
}))
vi.mock('@/views/HomeView.vue', () => ({ default: { template: '<div />' } }))
vi.mock('@/views/TodoView.vue', () => ({ default: { template: '<div />' } }))
vi.mock('@/views/KnowledgeWorkspaceView.vue', () => ({ default: { template: '<div />' } }))
vi.mock('@/views/CommunicationView.vue', () => ({ default: { template: '<div />' } }))

import router from '@/router'
import CapabilityAwareLayout from '@/layouts/CapabilityAwareLayout.vue'

describe('官网介绍页与现网路由兼容契约', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    useSessionStore().initialized = true
  })

  it('未登录访问 / 原地留在 / 并由布局直接渲染 IntroView，不重定向到 /login', async () => {
    await router.push('/')
    expect(router.currentRoute.value.path).toBe('/')
    expect(router.currentRoute.value.name).toBe('home')

    const wrapper = mount(CapabilityAwareLayout, {
      global: { plugins: [router] },
    })
    await vi.waitFor(() => {
      expect(wrapper.find('[data-testid="intro-page"]').exists()).toBe(true)
    })
    expect(wrapper.find('[data-testid="app-layout-stub"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('已登录访问 / 直接渲染工作台 AppLayout，零变化', async () => {
    useSessionStore().account = {
      accountId: 'acc-1',
      member: { id: 'm-1', name: 'Tester', initial: 'T', color: '#4358d6', role: 'member' },
    } as AuthSession

    await router.push('/')
    expect(router.currentRoute.value.name).toBe('home')

    const wrapper = mount(CapabilityAwareLayout, {
      global: { plugins: [router] },
    })
    await flushPromises()
    expect(wrapper.find('[data-testid="app-layout-stub"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="intro-page"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('未登录访问受保护深链接照常跳转 /login?redirect=...', async () => {
    for (const target of ['/todo', '/notes', '/kb/kb-demo', '/communication']) {
      await router.push(target)
      expect(router.currentRoute.value.name).toBe('login')
      expect(router.currentRoute.value.query.redirect).toBe(target)
    }
  })

  it('/intro 为公开路由，已登录/未登录及服务端离线时均可秒开访问', async () => {
    expect(router.resolve('/intro').name).toBe('intro')
    expect(router.resolve('/intro').meta.public).toBe(true)

    // 未登录 + 服务端离线不可用
    useSessionStore().connectionError = 'server unreachable'
    await router.push('/intro')
    expect(router.currentRoute.value.name).toBe('intro')
    expect(router.currentRoute.value.path).toBe('/intro')

    // 已登录也可随时回看 /intro
    useSessionStore().connectionError = ''
    useSessionStore().account = {
      accountId: 'acc-1',
      member: { id: 'm-1', name: 'Tester', initial: 'T', color: '#4358d6', role: 'member' },
    } as AuthSession
    await router.push('/todo')
    await router.push('/intro')
    expect(router.currentRoute.value.name).toBe('intro')
  })

  it('所有既有公开路由与分享页 100% 保持公开零回归', () => {
    const publicPaths = [
      '/login',
      '/breathe',
      '/download',
      '/desktop',
      '/capabilities',
      '/f/file-demo',
      '/s/t/task-1',
      '/s/n/token-1',
      '/s/d/doc-1',
      '/s/drawing',
    ]
    for (const path of publicPaths) {
      expect(router.resolve(path).meta.public, `路径 ${path} 应保持公开`).toBe(true)
    }
  })
})
