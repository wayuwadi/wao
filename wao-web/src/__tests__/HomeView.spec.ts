import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import HomeView from '@/views/HomeView.vue'
import { __resetOrcaHubForTest } from '@/composables/useOrcaHub'
import {
  __resetRegiaCacheForTest,
  __resetRegiaPanoramaSignalForTest,
  requestOpenRegiaPanorama,
} from '@/utils/regiaDeck'

vi.mock('@/components/home/HomeTianrenGlance.vue', () => ({ default: { template: '<span>今日一卦</span>' } }))
vi.mock('@/api/codexMemberships', () => ({ fetchCodexMemberships: vi.fn().mockResolvedValue([]) }))
vi.mock('@/api/agyQuota', () => ({ fetchAgyQuotas: vi.fn().mockResolvedValue([]) }))
vi.mock('@/components/calendar/WeatherPanel.vue', () => ({ default: { template: '<span>天气</span>' } }))
vi.mock('@/api/ai', () => ({ fetchAiRuns: vi.fn(), fetchAiRunners: vi.fn(), fetchAiWorkflows: vi.fn() }))

describe('首页留白布局与轻交互', () => {
  afterEach(() => {
    delete window.waoOrcaBridge
    __resetOrcaHubForTest()
    __resetRegiaPanoramaSignalForTest()
    __resetRegiaCacheForTest()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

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

  it('指挥台收起态 v-if 彻底不挂载，可通过顶栏胶囊或决策中心全景信号展开并关闭卸载', async () => {
    window.waoOrcaBridge = {
      listBots: vi.fn(),
      send: vi.fn(),
      openBot: vi.fn().mockResolvedValue(true),
      getNeedsYouSnapshot: vi.fn().mockResolvedValue({
        installed: true,
        running: true,
        updatedAt: Date.now(),
        worktreesUpdatedAt: 0,
        needsYouCount: 0,
        workingCount: 1,
        items: [],
        bots: [],
      }),
      getRegiaSnapshot: vi.fn().mockResolvedValue({
        fetchedAt: Date.now(),
        installed: true,
        running: true,
        summary: { needsYou: 0, workingBots: 1, activeWorkers: 0, openPrs: 0 },
        bots: [{ id: 'b1', name: '测试 Bot', state: 'working', needsYouCount: 0, workerCount: 0 }],
        workers: [],
        items: [],
        openPrs: [],
      }),
    }
    const wrapper = mount(HomeView, { global: { plugins: [createPinia()] } })
    await flushPromises()
    expect(wrapper.find('.home-regia-slot').exists()).toBe(false)
    expect(wrapper.find('.home-rest-copy').exists()).toBe(true)
    expect(wrapper.find('time.home-clock').exists()).toBe(true)
    expect(wrapper.find('.home-companion-space').exists()).toBe(true)
    expect(wrapper.find('.twin-figure-button').exists()).toBe(true)

    // 通过决策中心全景信号展开：底部氛围区（大时钟、寄语与坐姿小人）通过 v-if 彻底卸载
    requestOpenRegiaPanorama()
    await flushPromises()
    expect(wrapper.find('.home-regia-slot').exists()).toBe(true)
    expect(wrapper.find('.home-rest-copy').exists()).toBe(false)
    expect(wrapper.find('time.home-clock').exists()).toBe(false)
    expect(wrapper.find('.home-companion-space').exists()).toBe(false)
    expect(wrapper.find('.twin-figure-button').exists()).toBe(false)

    // 再次点击首页指挥台胶囊收起并彻底卸载，同时完整恢复底部氛围区
    await wrapper.get('[data-testid="home-regia-pill"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('.home-regia-slot').exists()).toBe(false)
    expect(wrapper.find('.home-rest-copy').exists()).toBe(true)
    expect(wrapper.find('time.home-clock').exists()).toBe(true)
    expect(wrapper.find('.home-companion-space').exists()).toBe(true)
    expect(wrapper.find('.twin-figure-button').exists()).toBe(true)
    wrapper.unmount()
  })

  it('聚焦空闲预热仅在快照超过 30s 旧时触发，失焦时 0 触发且卸载清理定时器', async () => {
    vi.useFakeTimers()
    const getRegiaSnapshot = vi.fn().mockImplementation(async () => ({
      fetchedAt: Date.now(),
      installed: true,
      running: true,
      summary: { needsYou: 0, workingBots: 1, activeWorkers: 0, openPrs: 0 },
      bots: [{ id: 'b1', name: '预热 Bot', state: 'working', needsYouCount: 0, workerCount: 0 }],
      workers: [],
      items: [],
      openPrs: [],
    }))
    window.waoOrcaBridge = {
      listBots: vi.fn(),
      send: vi.fn(),
      openBot: vi.fn().mockResolvedValue(true),
      getRegiaSnapshot,
    }

    const wrapper = mount(HomeView, { global: { plugins: [createPinia()] } })
    // 失焦立即取消待执行预热，推进时间也不发起请求
    window.dispatchEvent(new Event('blur'))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getRegiaSnapshot).not.toHaveBeenCalled()

    // 恢复聚焦后空闲预热触发一次
    window.dispatchEvent(new Event('focus'))
    await vi.advanceTimersByTimeAsync(3_000)
    await flushPromises()
    expect(getRegiaSnapshot).toHaveBeenCalledTimes(1)

    // 30s 内收到桌面推送事件不再重复预热
    window.dispatchEvent(new CustomEvent('wao-orca-updated', { detail: { running: true, needsYouCount: 0, workingCount: 1 } }))
    await vi.advanceTimersByTimeAsync(3_000)
    await flushPromises()
    expect(getRegiaSnapshot).toHaveBeenCalledTimes(1)

    // 超过 30s 后收到推送事件再触发受控预热
    await vi.advanceTimersByTimeAsync(31_000)
    window.dispatchEvent(new CustomEvent('wao-orca-updated', { detail: { running: true, needsYouCount: 0, workingCount: 1 } }))
    await vi.advanceTimersByTimeAsync(3_000)
    await flushPromises()
    expect(getRegiaSnapshot).toHaveBeenCalledTimes(2)

    wrapper.unmount()
  })
})
