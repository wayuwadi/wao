import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { flushPromises, mount } from '@vue/test-utils'
import { useSessionStore } from '@/stores/session'
import { INTRO_THEME_STORAGE_KEY } from '@/data/introLanding'
import type { AuthSession } from '@/api/auth'
import SiteFooter from '@/components/SiteFooter.vue'
import IntroView from '@/views/IntroView.vue'

vi.mock('@/api/system', () => ({
  fetchPublicSiteInfo: vi.fn().mockResolvedValue({
    siteName: 'WAO Life OS',
    description: '个人事务与 AI 协作系统',
    icpNumber: '豫ICP备2024105476号-1',
    icpUrl: 'https://beian.miit.gov.cn',
  }),
}))

function createTestRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'home', component: IntroView },
      { path: '/login', name: 'login', component: { template: '<div />' } },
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

describe('IntroView 官网实景交互演播台、像素微生态与整屏翻页全链路交互', () => {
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
    await router.push('/')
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

  it('未登录与已登录展示对应鉴权感知 CTA，保留胶囊导航、下载、ICP 备案与 Eco Footer 屏保入口，且无一呼吸链接', async () => {
    const guest = await mountIntro(false)
    expect(guest.find('[data-testid="intro-nav-island"]').exists()).toBe(true)
    expect(guest.find('[data-testid="intro-scroll-beam"]').exists()).toBe(true)
    expect(guest.get('[data-testid="nav-primary-cta"]').text()).toBe('登录')
    expect(guest.get('[data-testid="nav-primary-cta"]').attributes('href')).toBe('/login')
    expect(guest.get('[data-testid="bottom-primary-cta"]').text()).toBe('立即进入 WAO')
    expect(guest.get('[data-testid="bottom-download-cta"]').attributes('href')).toBe('/download')
    expect(guest.find('[data-testid="footer-breathe-link"]').exists()).toBe(false)
    expect(guest.find('a[href="/breathe"]').exists()).toBe(false)
    expect(guest.find('[data-testid="intro-eco-footer"]').exists()).toBe(true)
    expect(guest.find('[data-testid="eco-footer-canvas"]').exists()).toBe(true)
    expect(guest.get('[data-testid="footer-preview-screensaver"]').text()).toContain('预览屏保')
    expect(guest.text()).toContain('豫ICP备2024105476号-1')
    expect(guest.get('a[href="https://beian.miit.gov.cn"]').text()).toBe('豫ICP备2024105476号-1')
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

  it('04 DETAILS 实景交互演播台全 5 场景微交互、键盘 Tab 切换与跨端 iPhone 实时联动均正常工作', async () => {
    const wrapper = await mountIntro(false)
    expect(wrapper.find('[data-testid="intro-live-showcase"]').exists()).toBe(true)
    expect(wrapper.findAll('[data-testid^="showcase-tab-"]')).toHaveLength(5)

    // Scene 01: Cockpit todos & rhythm toggle
    expect(wrapper.get('[data-testid="cockpit-todo-count"]').text()).toContain('1/3')
    await wrapper.get('[data-testid="cockpit-todo-1"]').trigger('click')
    expect(wrapper.get('[data-testid="cockpit-todo-count"]').text()).toContain('2/3')
    await wrapper.get('[data-testid="cockpit-rhythm-meditation"]').trigger('click')
    expect(wrapper.get('[data-testid="cockpit-rhythm-badge"]').text()).toContain('冥想')
    await wrapper.get('[data-testid="cockpit-rhythm-ready"]').trigger('click')
    expect(wrapper.get('[data-testid="cockpit-rhythm-badge"]').text()).toContain('已就位')

    // Keyboard ArrowRight switches to Scene 02
    await wrapper.get('[data-testid="showcase-tab-cockpit"]').trigger('keydown', { key: 'ArrowRight' })
    expect(wrapper.find('[data-testid="scene-chat-pip"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="chat-orca-receipt"]').text()).toContain('Orca Done')

    // Scene 02: dual copy, pin toggle, and 1-line privacy micro-capsule collapse/expand
    await wrapper.get('[data-testid="chat-copy-md"]').trigger('click')
    expect(wrapper.get('[data-testid="showcase-feedback"]').text()).toContain('Markdown')
    await wrapper.get('[data-testid="chat-pip-pin"]').trigger('click')
    expect(wrapper.get('[data-testid="chat-pip-status"]').text()).toContain('跨应用悬浮')
    await wrapper.get('[data-testid="chat-pip-min"]').trigger('click')
    expect(wrapper.get('[data-testid="chat-pip-float"]').classes()).toContain('minimized')
    expect(wrapper.get('[data-testid="chat-pip-status"]').text()).toContain('画面已藏')
    await wrapper.get('[data-testid="chat-pip-min"]').trigger('click')
    expect(wrapper.get('[data-testid="chat-pip-float"]').classes()).not.toContain('minimized')

    // Scene 03: Xmind frameless mindmap collapse/count badge, add leaf, and dynamic SVG trunk
    await wrapper.get('[data-testid="showcase-tab-mindmap"]').trigger('click')
    expect(wrapper.find('[data-testid="scene-mindmap"]').exists()).toBe(true)
    expect(wrapper.findAll('[data-testid="mm-trunk-svg"] path')).toHaveLength(3)
    expect(wrapper.findAll('[data-testid="mm-leaves-list"] .mm-leaf-item')).toHaveLength(3)
    await wrapper.get('[data-testid="mm-add-btn"]').trigger('click')
    expect(wrapper.findAll('[data-testid="mm-leaves-list"] .mm-leaf-item')).toHaveLength(4)
    await wrapper.get('[data-testid="mm-collapse-btn"]').trigger('click')
    expect(wrapper.find('[data-testid="mm-leaves-list"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="mm-add-btn"]').text()).toBe('4')
    await wrapper.get('[data-testid="mm-add-btn"]').trigger('click')
    expect(wrapper.findAll('[data-testid="mm-leaves-list"] .mm-leaf-item')).toHaveLength(4)
    await wrapper.get('[data-testid="mm-branch2-collapse-btn"]').trigger('click')
    expect(wrapper.get('[data-testid="mm-branch2-count-btn"]').text()).toBe('2')

    // Scene 04: Phrase drill-down 0ms & back + history chips + WeRead cards & share feedback
    await wrapper.get('[data-testid="showcase-tab-lookup-weread"]').trigger('click')
    expect(wrapper.find('[data-testid="lookup-phrase-view"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="lookup-history-card"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="weread-secondary-card"]').exists()).toBe(true)
    await wrapper.get('[data-testid="lookup-word-announcement"]').trigger('click')
    expect(wrapper.find('[data-testid="lookup-word-view"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="lookup-back-btn"]').text()).toContain('See announcement')
    await wrapper.get('[data-testid="lookup-back-btn"]').trigger('click')
    expect(wrapper.find('[data-testid="lookup-phrase-view"]').exists()).toBe(true)
    await wrapper.get('[data-testid="weread-share-quote"]').trigger('click')
    expect(wrapper.get('[data-testid="weread-notice"]').text()).toContain('金句卡已分享')

    // Scene 05: Multi-device Run anywhere + iPhone live sync + coaxial feedback/dock shift
    await wrapper.get('[data-testid="showcase-tab-cross-device"]').trigger('click')
    expect(wrapper.get('[data-testid="showcase-stage-shell"]').classes()).toContain('has-phone')
    expect(wrapper.get('[data-testid="showcase-iphone-overlay"]').attributes('aria-hidden')).toBe('false')
    await wrapper.get('[data-testid="sync-quote-btn"]').trigger('click')
    expect(wrapper.get('[data-testid="iphone-live-slot"]').text()).toContain('新读书金句卡')
    expect(wrapper.get('[data-testid="showcase-feedback"]').classes()).toContain('dock-shifted')
    expect(wrapper.get('[data-testid="showcase-micro-dock"]').classes()).toContain('dock-shifted')
    await wrapper.get('[data-testid="sync-done-btn"]').trigger('click')
    expect(wrapper.get('[data-testid="iphone-live-slot"]').text()).toContain('Orca Done')

    // Keyboard ArrowLeft moves back to Scene 04
    await wrapper.get('[data-testid="showcase-tab-cross-device"]').trigger('keydown', { key: 'ArrowLeft' })
    expect(wrapper.find('[data-testid="scene-lookup-weread"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="showcase-feedback"]').classes()).not.toContain('dock-shifted')
    wrapper.unmount()
  })

  it('SiteFooter 默认移动端保持工作区紧凑模式，开启 showCopyrightOnMobile 仅在官网居中完整显示版权信息', async () => {
    mockMatchMedia({ '(max-width: 760px)': true, '(pointer: coarse)': true })

    const workspaceFooter = mount(SiteFooter)
    await flushPromises()
    expect(workspaceFooter.text()).toContain('浏览器使用')
    expect(workspaceFooter.text()).not.toContain('©')
    expect(workspaceFooter.get('footer').classes()).not.toContain('mobile-centered-copyright')
    workspaceFooter.unmount()

    const introFooter = mount(SiteFooter, {
      props: { showCopyrightOnMobile: true },
    })
    await flushPromises()
    expect(introFooter.text()).toContain('浏览器使用')
    expect(introFooter.text()).toContain('©')
    expect(introFooter.text()).toContain('WAO')
    expect(introFooter.get('footer').classes()).toContain('mobile-centered-copyright')
    introFooter.unmount()
  })

  it('移动端 Tab 条溢出时动态切换左右渐隐遮罩类名，避免文字硬切', async () => {
    const wrapper = await mountIntro(false)
    const scrollEl = wrapper.get('[data-testid="showcase-tabs-scroll"]').element as HTMLDivElement
    Object.defineProperty(scrollEl, 'scrollWidth', { configurable: true, value: 780 })
    Object.defineProperty(scrollEl, 'clientWidth', { configurable: true, value: 350 })

    scrollEl.scrollLeft = 0
    await wrapper.get('[data-testid="showcase-tabs-scroll"]').trigger('scroll')
    expect(wrapper.get('[data-testid="showcase-tabs-scroll"]').classes()).toContain('fade-right')

    scrollEl.scrollLeft = 180
    await wrapper.get('[data-testid="showcase-tabs-scroll"]').trigger('scroll')
    expect(wrapper.get('[data-testid="showcase-tabs-scroll"]').classes()).toContain('fade-both')

    scrollEl.scrollLeft = 430
    await wrapper.get('[data-testid="showcase-tabs-scroll"]').trigger('scroll')
    expect(wrapper.get('[data-testid="showcase-tabs-scroll"]').classes()).toContain('fade-left')
    wrapper.unmount()
  })

  it('06 FAQ 精简为 5 问手风琴并正确切换 aria-expanded，点击预览屏保可手动进入', async () => {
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

    expect(wrapper.get('[data-testid="intro-page"]').attributes('data-screensaver-active')).toBe('false')
    await wrapper.get('[data-testid="footer-preview-screensaver"]').trigger('click')
    expect(wrapper.get('[data-testid="intro-page"]').attributes('data-screensaver-active')).toBe('true')
    expect(wrapper.get('[data-testid="intro-idle-screensaver"]').classes()).toContain('active')
    wrapper.unmount()
  })

  it('右侧游标目录轨展示 000% 百分比与 6 条刻度，点击与键盘翻页正确切换激活幕且不劫持横向 Tab 滚动', async () => {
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

    // Wheel inside horizontal showcase-tabs-scroll is NOT hijacked
    const tabScroll = wrapper.get('.showcase-tabs-scroll').element
    const tabWheel = new WheelEvent('wheel', { deltaY: 48, cancelable: true, bubbles: true })
    tabScroll.dispatchEvent(tabWheel)
    await flushPromises()
    expect(tabWheel.defaultPrevented).toBe(false)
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
