import { describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import HomeView from '@/views/HomeView.vue'

vi.mock('@/components/home/HomeTianrenGlance.vue', () => ({ default: { template: '<span>今日一卦</span>' } }))
vi.mock('@/api/codexMemberships', () => ({ fetchCodexMemberships: vi.fn().mockResolvedValue([]) }))
vi.mock('@/api/agyQuota', () => ({ fetchAgyQuotas: vi.fn().mockResolvedValue([]) }))
vi.mock('@/components/calendar/WeatherPanel.vue', () => ({ default: { template: '<span>天气</span>' } }))
vi.mock('@/api/ai', () => ({ fetchAiRuns: vi.fn(), fetchAiRunners: vi.fn(), fetchAiWorkflows: vi.fn() }))

describe('首页留白布局与轻交互', () => {
  it('保留天气、卦象、整分时钟与双生形象，移除冗余休息与写作入口及执行队列', async () => {
    const wrapper = mount(HomeView, { global: { plugins: [createPinia()] } })
    expect(wrapper.text()).toContain('今日一卦')
    expect(wrapper.text()).toContain('天气')
    expect(wrapper.find('time.home-clock').text()).toMatch(/^\d{2}:\d{2}$/)
    expect(wrapper.find('.twin-figure-button').exists()).toBe(true)
    expect(wrapper.find('.rest-entrance').exists()).toBe(false)
    expect(wrapper.find('.writing-entrance').exists()).toBe(false)
    expect(wrapper.text()).not.toMatch(/休息一下|写点东西|按住留白或右键|功能探索/)
    expect(wrapper.text()).not.toMatch(/AI Run|Runner|执行电脑|AI 工作流/)

    const api = await import('@/api/ai')
    expect(api.fetchAiRuns).not.toHaveBeenCalled()
    expect(api.fetchAiRunners).not.toHaveBeenCalled()
    expect(api.fetchAiWorkflows).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('随机寄语模式下支持手动换一句，点击双生形象弹出轻气泡且不显示旧执行详情', async () => {
    const wrapper = mount(HomeView, { global: { plugins: [createPinia()] } })
    await flushPromises()
    const initialQuote = wrapper.get('.home-quote').text()
    expect(initialQuote.length).toBeGreaterThan(0)

    await wrapper.get('[aria-label="换一句寄语"]').trigger('click')
    const nextQuote = wrapper.get('.home-quote').text()
    expect(nextQuote.length).toBeGreaterThan(0)
    expect(nextQuote).not.toBe(initialQuote)

    await wrapper.get('.twin-figure-button').trigger('click')
    expect(wrapper.find('.twin-bubble').exists()).toBe(true)
    expect(wrapper.find('.goal-launcher, .auto-run-policy, .run-detail-meta, .run-activity-detail').exists()).toBe(false)
    wrapper.unmount()
  })
})
