import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import SideNav from '@/components/nav/SideNav.vue'

vi.mock('@/api/system', () => ({
  fetchExternalAppRegistry: vi.fn<() => Promise<{ apps: never[] }>>().mockResolvedValue({ apps: [] }),
}))

async function mountSideNav(initialPath = '/todo') {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }],
  })
  await router.push(initialPath)
  const view = mount(SideNav, {
    attachTo: document.body,
    global: { plugins: [router] },
  })
  return { view, router }
}

describe('ALL IN WAO 全屏彩蛋', () => {
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
    window.matchMedia = vi.fn<(query: string) => MediaQueryList>().mockReturnValue({
      matches: false,
      media: '',
      onchange: null,
      addListener: vi.fn<() => void>(),
      removeListener: vi.fn<() => void>(),
      addEventListener: vi.fn<() => void>(),
      removeEventListener: vi.fn<() => void>(),
      dispatchEvent: vi.fn<() => boolean>().mockReturnValue(false),
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    document.body.replaceChildren()
  })

  it('单击与双击左上角图标仅回首页，不触发全屏彩蛋', async () => {
    const { view, router } = await mountSideNav('/todo')
    const brand = view.get('.side-brand')

    await brand.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/')
    expect(document.body.querySelector('[data-wao-easter="all-in-wao"]')).toBeNull()

    await brand.trigger('click')
    await flushPromises()
    expect(document.body.querySelector('[data-wao-easter="all-in-wao"]')).toBeNull()

    view.unmount()
  })

  it('短时间连击左上角图标三次触发 ALL IN WAO 全屏彩蛋', async () => {
    const { view } = await mountSideNav('/')
    const brand = view.get('.side-brand')

    await brand.trigger('click')
    await brand.trigger('click')
    expect(brand.classes()).toContain('charging')

    await brand.trigger('click')
    await flushPromises()

    const overlay = document.body.querySelector('[data-wao-easter="all-in-wao"]')
    expect(overlay).not.toBeNull()
    expect(overlay?.textContent).toContain('ALL IN WAO')
    expect(overlay?.textContent).toContain('把沟通、待办、小记、知识库、日程与 AI 放进同一处')
    expect(overlay?.textContent).toContain('消息')
    expect(overlay?.textContent).toContain('待办')
    expect(overlay?.textContent).toContain('知识库')
    expect(overlay?.textContent).toContain('AI 协作')

    view.unmount()
  })

  it('超过连击时间窗口后重新计数，不会误触发彩蛋', async () => {
    vi.useFakeTimers()
    const { view } = await mountSideNav('/')
    const brand = view.get('.side-brand')

    await brand.trigger('click')
    await brand.trigger('click')
    vi.advanceTimersByTime(750)
    await brand.trigger('click')
    await flushPromises()

    expect(document.body.querySelector('[data-wao-easter="all-in-wao"]')).toBeNull()
    view.unmount()
  })

  it('支持按 Esc 或点击回到 WAO 按钮退出彩蛋', async () => {
    const { view } = await mountSideNav('/')
    const brand = view.get('.side-brand')

    await brand.trigger('click')
    await brand.trigger('click')
    await brand.trigger('click')
    await flushPromises()
    expect(document.body.querySelector('[data-wao-easter="all-in-wao"]')).not.toBeNull()

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(document.body.querySelector('[data-wao-easter="all-in-wao"]')).toBeNull()

    await brand.trigger('click')
    await brand.trigger('click')
    await brand.trigger('click')
    await flushPromises()
    const returnBtn = document.body.querySelector<HTMLButtonElement>('.return-btn')
    expect(returnBtn).not.toBeNull()
    returnBtn?.click()
    await flushPromises()
    expect(document.body.querySelector('[data-wao-easter="all-in-wao"]')).toBeNull()

    view.unmount()
  })
})
