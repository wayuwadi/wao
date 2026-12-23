import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import HomeView from '@/views/HomeView.vue'
import HeaderClock from '@/components/nav/HeaderClock.vue'
import { resetWaoTimeGlobalForTest } from '@/composables/waoTimeGlobal'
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
    ],
  })
}

describe('娃与娃Time 仪式感模式与寄语配置', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    localStorage.clear()
    sessionStorage.clear()
    setActivePinia(createPinia())
    resetWaoTimeGlobalForTest()
    preferenceApi.fetchPreference.mockResolvedValue('')
    preferenceApi.savePreference.mockResolvedValue(undefined)
    window.matchMedia = vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })
  })

  afterEach(() => {
    resetWaoTimeGlobalForTest()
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

  it('精确判定 18:00-24:00 默认时段、跨午夜时段、异常配置回退与旧配置兼容', () => {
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
    // 旧偏好无 globalCyber / copyMode / customCopy 时自动补全默认值
    expect(
      parseHomeWaoTimeSettings(JSON.stringify({ enabled: true, startMinute: 19 * 60, endMinute: 23 * 60 })),
    ).toEqual({
      enabled: true,
      globalCyber: true,
      startMinute: 19 * 60,
      endMinute: 23 * 60,
      copyMode: 'random',
      customCopy: '',
    })
  })

  it('19:30 进入首页自动展示 娃与娃Time 同源留白舞台，随整分刷新且无重复时段数字', async () => {
    vi.setSystemTime(new Date(2026, 11, 11, 19, 30, 50))
    const router = createTestRouter()
    await router.push('/')
    const wrapper = mount(HomeView, {
      global: { plugins: [router] },
    })

    const stageCard = wrapper.get('.home-rest-welcome')
    expect(stageCard.classes()).toContain('is-wao-time')
    expect(wrapper.get('.home-brand-signature').text()).toContain('娃与娃Time')
    expect(wrapper.get('time.home-clock').text()).toBe('19:30')
    expect(wrapper.get('.wao-time-trigger').text()).toBe('娃与娃Time')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(wrapper.get('time.home-clock').text()).toBe('19:31')
    expect(wrapper.find('.wao-time-stage').exists()).toBe(true)
    expect(wrapper.text()).toContain('今日一卦')

    wrapper.unmount()
  })

  it('日间保持白昼首页，支持一键预览、自定义寄语保存与失败原位重试', async () => {
    vi.setSystemTime(new Date(2026, 11, 11, 10, 0, 0))
    const router = createTestRouter()
    await router.push('/')
    const wrapper = mount(HomeView, {
      global: { plugins: [router] },
    })

    expect(wrapper.get('.home-rest-welcome').classes()).not.toContain('is-wao-time')
    expect(wrapper.get('.home-brand-signature').text()).toContain('一呼一吸')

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

    expect(wrapper.get('.wao-time-exit-preview').text()).toBe('退出预览')
    await wrapper.get('.wao-time-exit-preview').trigger('click')
    // 日间非时段不存在 force-off 覆盖：不再误显示「退出预览」。
    expect(wrapper.find('.wao-time-exit-preview').exists()).toBe(false)
    expect(wrapper.get('.home-rest-welcome').classes()).not.toContain('is-wao-time')

    await wrapper.get('[aria-label="自定义首页寄语"]').trigger('click')
    await flushPromises()
    dialog = document.body.querySelector('[aria-label="娃与娃Time"]')!
    // 起止时间使用 WaoSelect（带 28px 下拉箭头留白），开关为 role=switch 的滑动开关。
    expect(dialog.querySelectorAll('input[role="switch"]')).toHaveLength(2)
    expect(dialog.querySelectorAll('select')).toHaveLength(0)
    const triggers = dialog.querySelectorAll<HTMLButtonElement>('.wao-select-trigger')
    async function pick(trigger: HTMLButtonElement, label: string) {
      trigger.click()
      await flushPromises()
      Array.from(document.body.querySelectorAll<HTMLButtonElement>('.wao-select-option')).find(option => option.textContent?.includes(label))!.click()
      await flushPromises()
    }
    await pick(triggers[0]!, '19:00')
    await pick(triggers[1]!, '23:00')

    const customModeBtn = Array.from(dialog.querySelectorAll('[role="radio"]')).find(
      (btn) => btn.textContent?.trim() === '自定义文字',
    ) as HTMLButtonElement
    customModeBtn.click()
    await flushPromises()

    const input = dialog.querySelector('input[type="text"]') as HTMLInputElement
    input.value = '慢慢写，不赶路。'
    input.dispatchEvent(new Event('input'))
    await flushPromises()

    preferenceApi.savePreference.mockRejectedValueOnce(new Error('保存超时'))
    const saveBtn = Array.from(dialog.querySelectorAll('button')).find(
      (btn) => btn.textContent?.trim() === '保存',
    )!
    saveBtn.click()
    await flushPromises()

    expect(dialog.querySelector('[role="alert"]')?.textContent).toContain('保存超时')
    expect(document.body.contains(dialog)).toBe(true)
    expect(triggers[0]!.textContent).toContain('19:00')
    expect(input.value).toBe('慢慢写，不赶路。')

    saveBtn.click()
    await flushPromises()
    expect(preferenceApi.savePreference).toHaveBeenLastCalledWith(
      'home-wao-time-v1',
      JSON.stringify({
        enabled: true,
        globalCyber: true,
        startMinute: 19 * 60,
        endMinute: 23 * 60,
        copyMode: 'custom',
        customCopy: '慢慢写，不赶路。',
      }),
    )
    expect(document.body.querySelector('[aria-label="娃与娃Time"]')).toBeNull()
    expect(wrapper.get('.wao-time-trigger').attributes('title')).toContain('19:00 – 23:00')
    expect(wrapper.get('.home-quote').text()).toBe('慢慢写，不赶路。')
    expect(wrapper.find('[aria-label="换一句寄语"]').exists()).toBe(false)
    wrapper.unmount()
  })
})
