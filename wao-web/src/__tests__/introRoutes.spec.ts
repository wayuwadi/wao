import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { useSessionStore } from '@/stores/session'
import type { AuthSession } from '@/api/auth'

vi.mock('@/api/system', () => ({
  fetchPublicSiteInfo: vi.fn().mockResolvedValue({
    siteName: 'WAO Life OS',
    description: '个人事务与 AI 协作系统',
    icpNumber: '豫ICP备2024105476号-1',
    icpUrl: 'https://beian.miit.gov.cn',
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

describe('官网主页面与路由收敛兼容契约', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    useSessionStore().initialized = true
  })

  it('未登录访问 / 原地渲染新版官网 IntroView 并完整保留 ICP 备案页脚，无公开一呼吸入口', async () => {
    await router.push('/')
    expect(router.currentRoute.value.path).toBe('/')
    expect(router.currentRoute.value.name).toBe('home')

    const wrapper = mount(CapabilityAwareLayout, {
      global: { plugins: [router] },
    })
    await vi.waitFor(() => {
      expect(wrapper.find('[data-testid="intro-page"]').exists()).toBe(true)
    })
    await flushPromises()
    expect(wrapper.find('[data-testid="app-layout-stub"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('WAO Life OS')
    expect(wrapper.text()).toContain('个人事务与 AI 协作系统')
    expect(wrapper.text()).toContain('豫ICP备2024105476号-1')
    expect(wrapper.get('a[href="https://beian.miit.gov.cn"]').text()).toBe('豫ICP备2024105476号-1')
    expect(wrapper.find('[data-testid="footer-breathe-link"]').exists()).toBe(false)
    expect(wrapper.find('a[href="/breathe"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('已登录访问 / 直接渲染工作台 AppLayout，零闪屏零变化', async () => {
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

  it('/intro 与 /breathe 平滑重定向至 /（不 404），离线与登录态均可正常落地', async () => {
    // 未登录 + 服务端离线不可用
    useSessionStore().connectionError = 'server unreachable'
    for (const legacyPath of ['/intro', '/breathe']) {
      await router.push(legacyPath)
      expect(router.currentRoute.value.path).toBe('/')
      expect(router.currentRoute.value.name).toBe('home')
      expect(router.currentRoute.value.name).not.toBe('not-found')
    }

    // 已登录访问旧链接同样平滑落地至 /
    useSessionStore().connectionError = ''
    useSessionStore().account = {
      accountId: 'acc-1',
      member: { id: 'm-1', name: 'Tester', initial: 'T', color: '#4358d6', role: 'member' },
    } as AuthSession
    for (const legacyPath of ['/intro', '/breathe']) {
      await router.push('/todo')
      await router.push(legacyPath)
      expect(router.currentRoute.value.path).toBe('/')
      expect(router.currentRoute.value.name).toBe('home')
    }
  })

  it('index.html 默认标题不含一呼吸残留，且所有既有公开路由与分享页保持公开零回归', () => {
    const indexHtml = readFileSync(resolve(process.cwd(), 'index.html'), 'utf-8')
    expect(indexHtml).toContain('<title>WAO Life OS</title>')
    expect(indexHtml).not.toContain('一呼吸')
    expect(indexHtml).not.toContain('一呼一吸')

    const publicPaths = [
      '/login',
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
