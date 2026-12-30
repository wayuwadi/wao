import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { flushPromises, mount } from '@vue/test-utils'
import { useSessionStore } from '@/stores/session'
import { INTRO_THEME_STORAGE_KEY } from '@/data/introLanding'
import type { AuthSession } from '@/api/auth'
import IntroView from '@/views/IntroView.vue'

vi.mock('@/api/system', () => ({
  fetchPublicSiteInfo: vi.fn().mockResolvedValue({
    siteName: 'WAO',
    description: 'AI 原生工作与生活空间',
    icpNumber: '',
    icpUrl: '',
  }),
}))

function createTestRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'home', component: { template: '<div />' } },
      { path: '/intro', name: 'intro', component: IntroView },
      { path: '/login', name: 'login', component: { template: '<div />' } },
      { path: '/breathe', name: 'breathe', component: { template: '<div />' } },
      { path: '/download', name: 'download', component: { template: '<div />' } },
    ],
  })
}

function mockMatchMedia(overrides: Record<string, boolean> = {}) {
  const listeners = new Map<string, Set<(e: MediaQueryListEvent) => void>>()
  const fn = vi.fn((query: string): MediaQueryList => {
    const matches = overrides[query] ?? (query === '(pointer: fine)')
    return {
      matches,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: (_event: string, cb: EventListenerOrEventListenerObject) => {
        if (typeof cb === 'function') {
          if (!listeners.has(query)) listeners.set(query, new Set())
          listeners.get(query)!.add(cb as (e: MediaQueryListEvent) => void)
        }
      },
      removeEventListener: (_event: string, cb: EventListenerOrEventListenerObject) => {
        if (typeof cb === 'function') {
          listeners.get(query)?.delete(cb as (e: MediaQueryListEvent) => void)
        }
      },
      dispatchEvent: vi.fn(() => true),
    } as unknown as MediaQueryList
  })
  Object.defineProperty(window, 'matchMedia', { writable: true, configurable: true, value: fn })
  return {
    fn,
    emitChange(query: string, matches: boolean) {
      overrides[query] = matches
      listeners.get(query)?.forEach((cb) => cb({ matches, media: query } as MediaQueryListEvent))
    },
  }
}

describe('IntroView 官网减噪重塑与整屏翻页全链路交互', () => {
  beforeEach(() => {
    localStorage.clear()
    document.documentElement.dataset.theme = 'light'
    document.documentElement.style.colorScheme = 'light'
    delete document.documentElement.dataset.waoTime
    delete document.documentElement.dataset.introScrollbar
    document.body.style.overflow = ''
    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 1440 })
    Object.defineProperty(window, 'innerHeight', { writable: true, configurable: true, value: 900 })
    window.scrollTo = vi.fn()
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    mockMatchMedia()
    setActivePinia(createPinia())
  })

  afterEach(() => {
    document.body.style.overflow = ''
    vi.restoreAllMocks()
  })

  async function mountIntro(authed = false) {
    const router = createTestRouter()
    await router.push('/intro')
    await router.isReady()
    if (authed) {
      useSessionStore().account = {
        accountId: 'acc-1',
        member: { id: 'm-1', name: '林舟', initial: '林', color: '#4358d6', role: 'member' },
      } as AuthSession
    }
    const wrapper = mount(IntroView, {
      global: { plugins: [router] },
    })
    await flushPromises()
    return wrapper
  }

  it('默认暗黑旗舰质感，支持 scoped 三主题切换且绝不污染全局 document.documentElement.dataset.theme', async () => {
    const wrapper = await mountIntro(false)
    const root = wrapper.get('[data-testid="intro-page"]')
    expect(root.attributes('data-intro-theme')).toBe('dark')
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(document.documentElement.dataset.introScrollbar).toBe('dark')
    expect(document.documentElement.style.colorScheme).toBe('dark')

    await wrapper.get('[data-testid="intro-theme-light"]').trigger('click')
    expect(root.attributes('data-intro-theme')).toBe('light')
    expect(localStorage.getItem(INTRO_THEME_STORAGE_KEY)).toBe('light')
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(document.documentElement.dataset.introScrollbar).toBe('light')
    expect(document.documentElement.style.colorScheme).toBe('light')

    await wrapper.get('[data-testid="intro-theme-cyber"]').trigger('click')
    expect(root.attributes('data-intro-theme')).toBe('cyber')
    expect(localStorage.getItem(INTRO_THEME_STORAGE_KEY)).toBe('cyber')
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(document.documentElement.dataset.waoTime).toBeUndefined()
    expect(document.documentElement.dataset.introScrollbar).toBe('cyber')
    expect(document.documentElement.style.colorScheme).toBe('dark')

    await wrapper.get('[data-testid="intro-theme-dark"]').trigger('click')
    expect(root.attributes('data-intro-theme')).toBe('dark')
    expect(document.documentElement.dataset.introScrollbar).toBe('dark')
    expect(document.documentElement.style.colorScheme).toBe('dark')
    wrapper.unmount()
    expect(document.documentElement.dataset.introScrollbar).toBeUndefined()
    expect(document.documentElement.style.colorScheme).toBe('light')
  })

  it('未登录与已登录展示对应鉴权感知 CTA，保留胶囊导航、下载与呼吸片刻入口', async () => {
    const guest = await mountIntro(false)
    expect(guest.find('[data-testid="intro-nav-island"]').exists()).toBe(true)
    expect(guest.find('[data-testid="intro-scroll-beam"]').exists()).toBe(true)
    expect(guest.get('[data-testid="nav-primary-cta"]').text()).toBe('登录')
    expect(guest.get('[data-testid="nav-primary-cta"]').attributes('href')).toBe('/login')
    expect(guest.get('[data-testid="bottom-primary-cta"]').text()).toBe('立即进入 WAO')
    expect(guest.get('[data-testid="bottom-download-cta"]').attributes('href')).toBe('/download')
    expect(guest.get('[data-testid="footer-breathe-link"]').attributes('href')).toBe('/breathe')
    guest.unmount()

    const authed = await mountIntro(true)
    expect(authed.get('[data-testid="nav-primary-cta"]').text()).toBe('返回工作台')
    expect(authed.get('[data-testid="nav-primary-cta"]').attributes('href')).toBe('/')
    expect(authed.get('[data-testid="hero-primary-cta"]').text()).toBe('返回工作台')
    expect(authed.get('[data-testid="bottom-primary-cta"]').text()).toBe('返回工作台')
    authed.unmount()
  })

  it('01 COCKPIT 驾驶舱 4 页签可完整切换且保持结构稳定', async () => {
    const wrapper = await mountIntro(false)
    expect(wrapper.get('[data-testid="hero-window-title"]').text()).toContain('即时协同')

    await wrapper.get('[data-testid="hero-tab-kb"]').trigger('click')
    expect(wrapper.get('[data-testid="hero-window-title"]').text()).toContain('块级文档')

    await wrapper.get('[data-testid="hero-tab-voice"]').trigger('click')
    expect(wrapper.get('[data-testid="hero-window-title"]').text()).toContain('录音纪要')

    await wrapper.get('[data-testid="hero-tab-read"]').trigger('click')
    expect(wrapper.get('[data-testid="hero-window-title"]').text()).toContain('微信读书')
    wrapper.unmount()
  })

  it('02 CORE HUB 智能光核支持 4 能力节点切换与按住共鸣互动', async () => {
    const wrapper = await mountIntro(false)
    expect(wrapper.get('[data-testid="hub-readout"]').text()).toContain('@数字分身')

    await wrapper.get('[data-testid="hub-node-docs"]').trigger('click')
    expect(wrapper.get('[data-testid="hub-readout"]').text()).toContain('无框共生导图')

    await wrapper.get('[data-testid="hub-node-voice"]').trigger('click')
    expect(wrapper.get('[data-testid="hub-readout"]').text()).toContain('⌘⇧Y')

    await wrapper.get('[data-testid="hub-node-weread"]').trigger('click')
    expect(wrapper.get('[data-testid="hub-readout"]').text()).toContain('微信读书')

    const coreBtn = wrapper.get('[data-testid="hub-core-button"]')
    await coreBtn.trigger('pointerdown')
    expect(wrapper.get('[data-testid="hub-core-hint"]').text()).toContain('共鸣蓄能中')

    window.dispatchEvent(new Event('pointerup'))
    await flushPromises()
    expect(wrapper.get('[data-testid="hub-core-hint"]').text()).toContain('已同步全部节点')
    wrapper.unmount()
  })

  it('03 FLOWS 单焦点核心流 4 步可完整切换', async () => {
    const wrapper = await mountIntro(false)
    const cases: Array<[string, string]> = [
      ['action', '消息一键转待办'],
      ['visual', '块级文档与无框导图'],
      ['memory', '录音、划词与书摘'],
      ['rhythm', '低侵入晨间轻胶囊'],
    ]
    for (const [id, expected] of cases) {
      await wrapper.get(`[data-testid="flow-tab-${id}"]`).trigger('click')
      expect(wrapper.get('[data-testid="flow-stage-panel"]').text()).toContain(expected)
    }
    wrapper.unmount()
  })

  it('04 DETAILS 横滑画廊包含 6 张工艺卡，点击检视弹窗支持 Esc 与遮罩关闭并恢复滚动锁', async () => {
    const wrapper = await mountIntro(false)
    const cards = wrapper.findAll('[data-testid^="gallery-card-"]')
    expect(cards).toHaveLength(6)
    expect(wrapper.get('[data-testid="gallery-prev-btn"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="gallery-prev-btn"]').attributes('aria-disabled')).toBe('true')
    expect(wrapper.find('[data-testid="intro-inspect-modal"]').exists()).toBe(false)

    await wrapper.get('[data-testid="gallery-card-companion-video"]').trigger('click')
    expect(wrapper.find('[data-testid="intro-inspect-modal"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="intro-inspect-modal"]').text()).toContain('伴随视频 1 行隐私微胶囊')
    expect(document.body.style.overflow).toBe('hidden')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(wrapper.find('[data-testid="intro-inspect-modal"]').exists()).toBe(false)
    expect(document.body.style.overflow).toBe('')

    await wrapper.get('[data-testid="gallery-card-morning-rhythm"]').trigger('click')
    expect(wrapper.find('[data-testid="intro-inspect-modal"]').exists()).toBe(true)
    await wrapper.get('[data-testid="intro-inspect-modal"]').trigger('click')
    expect(wrapper.find('[data-testid="intro-inspect-modal"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('06 FAQ 精简为 5 问手风琴并正确切换 aria-expanded', async () => {
    const wrapper = await mountIntro(false)
    const triggers = wrapper.findAll('[data-testid^="faq-trigger-"]')
    expect(triggers).toHaveLength(5)

    const first = wrapper.get('[data-testid="faq-trigger-what-is-wao"]')
    expect(first.attributes('aria-expanded')).toBe('true')
    await first.trigger('click')
    expect(first.attributes('aria-expanded')).toBe('false')

    const second = wrapper.get('[data-testid="faq-trigger-privacy-security"]')
    expect(second.attributes('aria-expanded')).toBe('false')
    await second.trigger('click')
    expect(second.attributes('aria-expanded')).toBe('true')
    wrapper.unmount()
  })

  it('右侧游标目录轨展示 000% 百分比与 6 条刻度，点击与键盘翻页正确切换激活幕', async () => {
    const wrapper = await mountIntro(false)
    expect(wrapper.find('[data-testid="vernier-rail"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="vernier-pct"]').text()).toBe('000%')
    expect(wrapper.findAll('[data-testid^="vernier-dot-"]')).toHaveLength(6)
    expect(wrapper.get('[data-testid="vernier-dot-0"]').classes()).toContain('active')

    // Click dot 2 -> activates act 2
    await wrapper.get('[data-testid="vernier-dot-2"]').trigger('click')
    expect(wrapper.get('[data-testid="vernier-dot-2"]').classes()).toContain('active')
    expect(wrapper.get('[data-testid="nav-jump-2"]').classes()).toContain('active')

    // Keyboard ArrowDown -> advances to act 3, Home -> returns to act 0
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', cancelable: true }))
    await flushPromises()
    expect(wrapper.get('[data-testid="vernier-dot-3"]').classes()).toContain('active')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', cancelable: true }))
    await flushPromises()
    expect(wrapper.get('[data-testid="vernier-dot-0"]').classes()).toContain('active')

    // Desktop wheel >= 32px snaps to next act
    const acts = (wrapper.element as HTMLElement).querySelectorAll<HTMLElement>('[data-act-index]')
    acts.forEach((el, idx) => {
      vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
        top: idx * 900,
        bottom: (idx + 1) * 900,
        left: 0,
        right: 1440,
        width: 1440,
        height: 900,
        x: 0,
        y: idx * 900,
        toJSON: () => ({}),
      })
    })

    const wheelEvent = new WheelEvent('wheel', { deltaY: 48, cancelable: true })
    window.dispatchEvent(wheelEvent)
    await flushPromises()
    expect(wheelEvent.defaultPrevented).toBe(true)
    expect(wrapper.get('[data-testid="vernier-dot-1"]').classes()).toContain('active')

    // Wheel inside horizontal gallery-track is NOT hijacked
    const track = wrapper.get('[data-testid="gallery-track"]').element
    const galleryWheel = new WheelEvent('wheel', { deltaY: 48, cancelable: true, bubbles: true })
    track.dispatchEvent(galleryWheel)
    await flushPromises()
    expect(galleryWheel.defaultPrevented).toBe(false)
    wrapper.unmount()
  })

  it('prefers-reduced-motion 自动隐藏鼠标光晕并关闭滚轮整屏拦截', async () => {
    mockMatchMedia({ '(prefers-reduced-motion: reduce)': true, '(pointer: fine)': true })
    const wrapper = await mountIntro(false)
    expect(wrapper.get('[data-testid="intro-page"]').attributes('data-reduced-motion')).toBe('true')
    expect(wrapper.find('[data-testid="intro-cursor-halo"]').exists()).toBe(false)

    // Wheel should NOT be prevented when reduced motion is enabled
    const wheelEvent = new WheelEvent('wheel', { deltaY: 60, cancelable: true })
    window.dispatchEvent(wheelEvent)
    await flushPromises()
    expect(wheelEvent.defaultPrevented).toBe(false)
    wrapper.unmount()
  })
})
