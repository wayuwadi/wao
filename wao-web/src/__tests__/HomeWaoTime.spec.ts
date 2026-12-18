import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import HomeView from '@/views/HomeView.vue'
import HeaderClock from '@/components/nav/HeaderClock.vue'
import {
  DEFAULT_HOME_WAO_TIME,
  isWaoTimeActive,
  parseHomeWaoTimeSettings,
} from '@/components/home/waoTime'

const preferenceApi = vi.hoisted(() => ({
  fetchPreference: vi.fn<(key: string) => Promise<string>>(),
  savePreference: vi.fn<(key: string, value: string) => Promise<void>>(),
}))

vi.mock('@/api/favorites', () => preferenceApi)
vi.mock('@/components/home/HomeTianrenGlance.vue', () => ({ default: { template: '<span>今日一卦</span>' } }))
vi.mock('@/api/codexMemberships', () => ({ fetchCodexMemberships: vi.fn().mockResolvedValue([]) }))
vi.mock('@/api/agyQuota', () => ({ fetchAgyQuotas: vi.fn().mockResolvedValue([]) }))
vi.mock('@/components/calendar/WeatherPanel.vue', () => ({ default: { template: '<span>天气</span>' } }))

function createTestRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: HomeView },
      { path: '/notes', component: { template: '<div />' } },
      { path: '/breathe', component: { template: '<div />' } },
    ],
  })
}

describe('娃与娃Time 仪式感模式', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    localStorage.clear()
    setActivePinia(createPinia())
    preferenceApi.fetchPreference.mockResolvedValue('')
    preferenceApi.savePreference.mockResolvedValue(undefined)
    window.matchMedia = vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  it('顶栏按本机整分更新，跨天和从后台恢复时立即对时', async () => {
    vi.setSystemTime(new Date(2026, 11, 11, 23, 59, 59, 900))
    const wrapper = mount(HeaderClock)
    expect(wrapper.text()).toBe('23:59')
    const day = wrapper.attributes('title')
    await vi.advanceTimersByTimeAsync(100)
    expect(wrapper.text()).toBe('00:00')
    expect(wrapper.attributes('title')).not.toBe(day)
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(vi.getTimerCount()).toBe(0)
    vi.setSystemTime(new Date(2026, 11, 12, 8, 5, 20))
    hidden.mockReturnValue(false)
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()
    expect(wrapper.attributes('datetime')).toBe('08:05')
    vi.setSystemTime(new Date(2026, 11, 12, 12, 30))
    window.dispatchEvent(new Event('focus'))
    await flushPromises()
    expect(wrapper.text()).toBe('12:30')
    wrapper.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('精确判定 18:00-24:00 默认时段、跨午夜时段与异常配置回退', () => {
    expect(isWaoTimeActive(DEFAULT_HOME_WAO_TIME, new Date(2026, 11, 11, 17, 59))).toBe(false)
    expect(isWaoTimeActive(DEFAULT_HOME_WAO_TIME, new Date(2026, 11, 11, 18, 0))).toBe(true)
    expect(isWaoTimeActive(DEFAULT_HOME_WAO_TIME, new Date(2026, 11, 11, 23, 59))).toBe(true)
    expect(isWaoTimeActive(DEFAULT_HOME_WAO_TIME, new Date(2026, 11, 12, 0, 0))).toBe(false)
    expect(
      isWaoTimeActive({ ...DEFAULT_HOME_WAO_TIME, enabled: false }, new Date(2026, 11, 11, 20, 0)),
    ).toBe(false)

    const crossMidnight = { enabled: true, startMinute: 22 * 60, endMinute: 2 * 60 }
    expect(isWaoTimeActive(crossMidnight, new Date(2026, 11, 11, 21, 59))).toBe(false)
    expect(isWaoTimeActive(crossMidnight, new Date(2026, 11, 11, 23, 30))).toBe(true)
    expect(isWaoTimeActive(crossMidnight, new Date(2026, 11, 12, 1, 0))).toBe(true)
    expect(isWaoTimeActive(crossMidnight, new Date(2026, 11, 12, 2, 0))).toBe(false)

    expect(parseHomeWaoTimeSettings('not-json')).toEqual(DEFAULT_HOME_WAO_TIME)
    expect(
      parseHomeWaoTimeSettings(JSON.stringify({ enabled: true, startMinute: 600, endMinute: 600 })),
    ).toEqual(DEFAULT_HOME_WAO_TIME)
  })

  it('19:30 进入首页自动展示 娃与娃Time 光学仪式舞台且保留原有功能入口', async () => {
    vi.setSystemTime(new Date(2026, 11, 11, 19, 30, 12))
    const router = createTestRouter()
    await router.push('/')
    const wrapper = mount(HomeView, {
      global: {
        plugins: [router],
        stubs: { HomeCompanions: { template: '<span />', methods: { clear() {}, settle() {} } } },
      },
    })

    const stageCard = wrapper.get('.home-rest-welcome')
    expect(stageCard.classes()).toContain('is-wao-time')
    expect(wrapper.get('h1').text()).toBe('娃与娃Time')
    expect(wrapper.get('time.wao-time-clock').text()).toBe('19:30:12')
    await vi.advanceTimersByTimeAsync(1000)
    expect(wrapper.get('.wao-time-clock small').text()).toBe(':13')
    expect(wrapper.find('.wao-time-stage').exists()).toBe(true)
    expect(wrapper.text()).toContain('今日一卦')
    expect(wrapper.get('.rest-entrance').text()).toContain('休息一下')
    expect(wrapper.get('.writing-entrance').text()).toContain('写点东西')

    const openQuickNote = vi.fn().mockResolvedValue(true)
    vi.stubGlobal('waoDesktop', { openQuickNote })
    await wrapper.get('.writing-entrance').trigger('click')
    await flushPromises()
    expect(openQuickNote).toHaveBeenCalledTimes(1)
    expect(router.currentRoute.value.path).toBe('/')
    vi.unstubAllGlobals()

    wrapper.unmount()
  })

  it('日间保持白昼首页，支持一键预览、修改保存与失败原位重试', async () => {
    vi.setSystemTime(new Date(2026, 11, 11, 10, 0, 0))
    const router = createTestRouter()
    await router.push('/')
    const wrapper = mount(HomeView, {
      global: {
        plugins: [router],
        stubs: { HomeCompanions: { template: '<span />', methods: { clear() {}, settle() {} } } },
      },
    })

    expect(wrapper.get('.home-rest-welcome').classes()).not.toContain('is-wao-time')
    expect(wrapper.get('h1').text()).toBe('留一点空白，再开始。')

    await wrapper.get('.wao-time-trigger').trigger('click')
    await flushPromises()
    let dialog = document.body.querySelector('[aria-label="娃与娃Time"]')!
    expect(dialog).not.toBeNull()

    const previewBtn = Array.from(dialog.querySelectorAll('button')).find(
      (btn) => btn.textContent?.trim() === '预览效果',
    )!
    previewBtn.click()
    await flushPromises()
    expect(wrapper.get('.home-rest-welcome').classes()).toContain('is-wao-time')
    expect(wrapper.get('h1').text()).toBe('娃与娃Time')

    await wrapper.get('.wao-time-exit-preview').trigger('click')
    expect(wrapper.get('.home-rest-welcome').classes()).not.toContain('is-wao-time')

    await wrapper.get('.wao-time-trigger').trigger('click')
    await flushPromises()
    dialog = document.body.querySelector('[aria-label="娃与娃Time"]')!
    const selects = dialog.querySelectorAll('select')
    selects[0]!.value = String(19 * 60)
    selects[0]!.dispatchEvent(new Event('change'))
    selects[1]!.value = String(23 * 60)
    selects[1]!.dispatchEvent(new Event('change'))
    await flushPromises()

    preferenceApi.savePreference.mockRejectedValueOnce(new Error('保存超时'))
    const saveBtn = Array.from(dialog.querySelectorAll('button')).find(
      (btn) => btn.textContent?.trim() === '保存',
    )!
    saveBtn.click()
    await flushPromises()

    expect(dialog.querySelector('[role="alert"]')?.textContent).toContain('保存超时')
    expect(document.body.contains(dialog)).toBe(true)
    expect(selects[0]!.value).toBe(String(19 * 60))

    saveBtn.click()
    await flushPromises()
    expect(preferenceApi.savePreference).toHaveBeenLastCalledWith(
      'home-wao-time-v1',
      JSON.stringify({ enabled: true, startMinute: 19 * 60, endMinute: 23 * 60 }),
    )
    expect(document.body.querySelector('[aria-label="娃与娃Time"]')).toBeNull()
    expect(wrapper.get('.wao-time-trigger').text()).toContain('19:00 – 23:00')
    wrapper.unmount()
  })
})
