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

describe('IntroView 官网介绍页全链路交互', () => {
  beforeEach(() => {
    localStorage.clear()
    document.documentElement.dataset.theme = 'light'
    delete document.documentElement.dataset.waoTime
    document.body.style.overflow = ''
    setActivePinia(createPinia())
  })

  afterEach(() => {
    document.body.style.overflow = ''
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

  it('默认暗黑极客风，支持 scoped 三主题切换且绝不污染全局 document.documentElement.dataset.theme', async () => {
    const wrapper = await mountIntro(false)
    const root = wrapper.get('[data-testid="intro-page"]')
    expect(root.attributes('data-intro-theme')).toBe('dark')
    expect(document.documentElement.dataset.theme).toBe('light')

    await wrapper.get('[data-testid="intro-theme-light"]').trigger('click')
    expect(root.attributes('data-intro-theme')).toBe('light')
    expect(localStorage.getItem(INTRO_THEME_STORAGE_KEY)).toBe('light')
    expect(document.documentElement.dataset.theme).toBe('light')

    await wrapper.get('[data-testid="intro-theme-cyber"]').trigger('click')
    expect(root.attributes('data-intro-theme')).toBe('cyber')
    expect(localStorage.getItem(INTRO_THEME_STORAGE_KEY)).toBe('cyber')
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(document.documentElement.dataset.waoTime).toBeUndefined()

    await wrapper.get('[data-testid="intro-theme-dark"]').trigger('click')
    expect(root.attributes('data-intro-theme')).toBe('dark')
    wrapper.unmount()
  })

  it('未登录与已登录展示对应鉴权感知 CTA，页脚保留呼吸片刻入口', async () => {
    const guest = await mountIntro(false)
    expect(guest.get('[data-testid="nav-primary-cta"]').text()).toBe('登录')
    expect(guest.get('[data-testid="nav-primary-cta"]').attributes('href')).toBe('/login')
    expect(guest.get('[data-testid="nav-download-cta"]').attributes('href')).toBe('/download')
    expect(guest.get('[data-testid="bottom-primary-cta"]').text()).toBe('立即进入 WAO')
    expect(guest.get('[data-testid="footer-breathe-link"]').attributes('href')).toBe('/breathe')
    guest.unmount()

    const authed = await mountIntro(true)
    expect(authed.get('[data-testid="nav-primary-cta"]').text()).toBe('返回工作台')
    expect(authed.get('[data-testid="nav-primary-cta"]').attributes('href')).toBe('/')
    expect(authed.get('[data-testid="hero-primary-cta"]').text()).toBe('返回工作台')
    expect(authed.get('[data-testid="bottom-primary-cta"]').text()).toBe('返回工作台')
    authed.unmount()
  })

  it('首屏 macOS 交互桌面窗 4 页签可完整切换', async () => {
    const wrapper = await mountIntro(false)
    expect(wrapper.get('[data-testid="hero-window-title"]').text()).toContain('私聊与 AI 协同')

    await wrapper.get('[data-testid="hero-tab-kb"]').trigger('click')
    expect(wrapper.get('[data-testid="hero-window-title"]').text()).toContain('块级文档')

    await wrapper.get('[data-testid="hero-tab-board"]').trigger('click')
    expect(wrapper.get('[data-testid="hero-window-title"]').text()).toContain('思维导图')

    await wrapper.get('[data-testid="hero-tab-todo"]').trigger('click')
    expect(wrapper.get('[data-testid="hero-window-title"]').text()).toContain('每日待办')
    wrapper.unmount()
  })

  it('AI 协同 3 场景与核心工作流 6 模块全部真实切换', async () => {
    const wrapper = await mountIntro(false)

    // AI 3 scenes
    expect(wrapper.get('[data-testid="ai-stage-window"]').text()).toContain('@数字分身')
    await wrapper.get('[data-testid="ai-scene-receipt"]').trigger('click')
    expect(wrapper.get('[data-testid="ai-stage-window"]').text()).toContain('✓ Orca Done')
    await wrapper.get('[data-testid="ai-scene-needsyou"]').trigger('click')
    expect(wrapper.get('[data-testid="ai-stage-window"]').text()).toContain('Needs you')

    // Workflow 6 modules
    const cases: Array<[string, string]> = [
      ['im', '聊天与伴随多媒体'],
      ['doc', '块级文档与快捷小记'],
      ['draw', '无框导图与流程图画板'],
      ['voice', '本机 AI 录音纪要'],
      ['rhythm', '每日待办与节奏日历'],
      ['weread', '微信读书双向阅读飞轮'],
    ]
    for (const [id, titlePart] of cases) {
      await wrapper.get(`[data-testid="workflow-tab-${id}"]`).trigger('click')
      expect(wrapper.get('[data-testid="workflow-window-title"]').text()).toContain(titlePart)
      expect(wrapper.get('[data-testid="workflow-footer-bar"]').text().length).toBeGreaterThan(4)
    }
    wrapper.unmount()
  })

  it('12 宫格细节 Bento 弹窗开启、Esc 关闭、遮罩关闭与滚动锁恢复', async () => {
    const wrapper = await mountIntro(false)
    const tiles = wrapper.findAll('[data-testid^="bento-tile-"]')
    expect(tiles).toHaveLength(12)
    expect(wrapper.findAll('[data-testid="bento-table-dots"] .cell-tone')).toHaveLength(6)
    const uniqueBadges = new Set(tiles.map((tile) => tile.get('.tile-status').text()))
    expect(uniqueBadges.size).toBe(12)
    expect(wrapper.find('[data-testid="intro-inspect-modal"]').exists()).toBe(false)

    await wrapper.get('[data-testid="bento-tile-lookup"]').trigger('click')
    expect(wrapper.find('[data-testid="intro-inspect-modal"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="intro-inspect-modal"]').text()).toContain('快捷查词浮窗与短语下钻')
    expect(wrapper.findAll('[data-testid="intro-inspect-modal"] .preview-chip').length).toBeGreaterThanOrEqual(2)
    expect(document.body.style.overflow).toBe('hidden')

    // Esc closes modal and restores scroll
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(wrapper.find('[data-testid="intro-inspect-modal"]').exists()).toBe(false)
    expect(document.body.style.overflow).toBe('')

    // Backdrop click closes modal
    await wrapper.get('[data-testid="bento-tile-vault-aes"]').trigger('click')
    expect(wrapper.find('[data-testid="intro-inspect-modal"]').exists()).toBe(true)
    await wrapper.get('[data-testid="intro-inspect-modal"]').trigger('click')
    expect(wrapper.find('[data-testid="intro-inspect-modal"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('FAQ 手风琴包含 7 条问答并正确切换 aria-expanded', async () => {
    const wrapper = await mountIntro(false)
    const triggers = wrapper.findAll('[data-testid^="faq-trigger-"]')
    expect(triggers).toHaveLength(7)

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
})
