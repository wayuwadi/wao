import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useSessionStore } from '@/stores/session'
import type { AuthSession } from '@/api/auth'

vi.mock('@/layouts/CapabilityAwareLayout.vue', () => ({ default: { template: '<router-view />' } }))
vi.mock('@/views/KnowledgeWorkspaceView.vue', () => ({ default: { template: '<div />' } }))
vi.mock('@/views/TodoView.vue', () => ({ default: { template: '<div />' } }))

import router from '@/router'

describe('路由懒加载与核心守卫约束', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    setActivePinia(createPinia())
    useSessionStore().initialized = true
  })

  it('所有声明组件的路由均使用异步动态导入，避免重页面进入首屏主包', () => {
    const routesWithComponents = router
      .getRoutes()
      .filter((record) => record.components && Object.keys(record.components).length > 0)

    expect(routesWithComponents.length).toBeGreaterThan(30)
    for (const record of routesWithComponents) {
      for (const [viewName, component] of Object.entries(record.components ?? {})) {
        expect(
          typeof component,
          `路由 ${record.path} (${String(record.name ?? viewName)}) 必须使用 () => import(...) 懒加载`,
        ).toBe('function')
      }
    }
  })

  it('保留公开入口、旧路径重定向与知识库主导航记忆恢复', async () => {
    expect(router.resolve('/login').meta.public).toBe(true)
    expect(router.resolve('/download').meta.public).toBe(true)
    expect(router.resolve('/s/t/task-1').meta.public).toBe(true)
    expect(router.resolve('/s/drawing').meta.public).toBe(true)
    expect(router.resolve('/capabilities').meta.public).toBe(true)

    await router.push('/breathe')
    expect(router.currentRoute.value.path).toBe('/')
    await router.push('/intro')
    expect(router.currentRoute.value.path).toBe('/')

    useSessionStore().account = {
      accountId: 'acc-1',
      member: { id: 'member-1', name: 'Tester', initial: 'T', color: '#4358d6', role: 'member' },
    } as AuthSession

    await router.push('/knowledge')
    expect(router.currentRoute.value.path).toBe('/notes')

    await router.push('/drawings?drawing=dr-42')
    await router.push('/todo')
    await router.push('/knowledge')
    expect(router.currentRoute.value.path).toBe('/drawings')
    expect(router.currentRoute.value.query).toEqual({ drawing: 'dr-42' })

    await router.push('/notification-settings')
    expect(router.currentRoute.value.path).toBe('/settings')
    expect(router.currentRoute.value.query).toEqual({ tab: 'notifications' })
  })
})
