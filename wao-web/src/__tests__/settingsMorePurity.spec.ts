import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import NotificationSettingsPanel from '@/components/settings/NotificationSettingsPanel.vue'
import DailyRitualsSettingsPanel from '@/components/settings/DailyRitualsSettingsPanel.vue'
import HomeDateReminderSettings from '@/components/settings/HomeDateReminderSettings.vue'
import DigitalProfileFacts from '@/components/settings/DigitalProfileFacts.vue'
import { useSessionStore } from '@/stores/session'
import type { NotificationSettings } from '@/api/notificationSettings'

const notifApi = vi.hoisted(() => ({ fetch: vi.fn(), save: vi.fn() }))
const homeDateApi = vi.hoisted(() => ({ fetchHomeDateSettings: vi.fn(), saveHomeDateSettings: vi.fn() }))
const digitalApi = vi.hoisted(() => ({ fetchDigitalLibrary: vi.fn(), saveDigitalProfile: vi.fn() }))

vi.mock('@/api/notificationSettings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/notificationSettings')>()
  return {
    ...actual,
    fetchNotificationSettings: notifApi.fetch,
    saveNotificationSettings: notifApi.save,
  }
})

vi.mock('@/api/homeDateReminders', () => homeDateApi)
vi.mock('@/api/digitalMembers', () => digitalApi)

const PANEL_FILES = [
  'src/components/settings/NotificationSettingsPanel.vue',
  'src/components/settings/DailyRitualsSettingsPanel.vue',
  'src/components/settings/HomeDateReminderSettings.vue',
  'src/components/settings/DigitalProfileFacts.vue',
]

function readPanel(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), 'utf8')
}

const sampleNotificationSettings: NotificationSettings = {
  canManageSystem: true,
  system: {
    enabled: true,
    quietHoursEnabled: false,
    quietStart: '22:00',
    quietEnd: '08:00',
    taskActivity: false,
    taskSuccess: false,
    aiRunSuccess: false,
    aiRunFailure: false,
    manualTask: true,
    reminders: true,
    deliveryFailure: true,
    automation: true,
  },
  personal: {
    enabled: true,
    taskCreated: true,
    taskCompleted: true,
    aiRunSuccess: false,
    aiRunFailure: false,
    loginActivity: true,
  },
}

describe('E33 设置提醒与资料子面板组纯净减噪守卫', () => {
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
    useSessionStore().accept({
      accountId: 'acc-e33',
      member: { id: 'wg', name: '验收成员', initial: '验', color: '#4358d6', role: '管理员' },
      identities: [],
      createdAt: '2026-12-31',
    })
    notifApi.fetch.mockReset().mockResolvedValue(structuredClone(sampleNotificationSettings))
    notifApi.save.mockReset().mockImplementation(async (payload) => ({
      ...structuredClone(sampleNotificationSettings),
      system: payload.system ?? sampleNotificationSettings.system,
      personal: payload.personal,
    }))
    homeDateApi.fetchHomeDateSettings.mockReset().mockResolvedValue({
      enabled: true,
      solarTerms: true,
      revision: 1,
    })
    homeDateApi.saveHomeDateSettings.mockReset().mockResolvedValue({
      enabled: false,
      solarTerms: true,
      revision: 2,
    })
    digitalApi.fetchDigitalLibrary.mockReset().mockResolvedValue({
      profile: { gender: 'unknown', revision: 1 },
    })
    digitalApi.saveDigitalProfile.mockReset().mockResolvedValue({
      gender: 'male',
      revision: 2,
    })
  })

  it.each(PANEL_FILES)('%s 严守 0 backdrop-filter、0 无限动画且不使用低对比 weak 文字色', (file) => {
    const source = readPanel(file)
    expect(source).not.toMatch(/backdrop-filter\s*:/i)
    expect(source).not.toMatch(/animation\s*:[^;]*\binfinite\b/i)
    expect(source).not.toMatch(/animation-iteration-count\s*:\s*infinite/i)
    expect(source).not.toContain('--wao-text-weak')
  })

  it('NotificationSettingsPanel 移除冗余副标题并在卸载时清理监听与定时器', async () => {
    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    const clearIntervalSpy = vi.spyOn(window, 'clearInterval')

    const wrapper = mount(NotificationSettingsPanel, {
      global: { stubs: { DailyReminderSettingsPanel: true } },
    })
    await flushPromises()

    expect(wrapper.text()).not.toContain('系统通知由管理员共享管理；站内偏好只属于当前成员')
    expect(wrapper.text()).not.toContain('全组织共享。每日提醒保存为 WAO 站内记录')
    expect(wrapper.text()).not.toContain('按当前登录成员隔离，不改变其他成员看到的动态')
    expect(wrapper.find('.scope-tag').exists()).toBe(true)

    const beforeUnloadCalls = addSpy.mock.calls.filter(([name]) => name === 'beforeunload')
    expect(beforeUnloadCalls.length).toBeGreaterThan(0)

    wrapper.unmount()
    expect(removeSpy.mock.calls.some(([name]) => name === 'beforeunload')).toBe(true)
    expect(clearIntervalSpy).toHaveBeenCalled()

    addSpy.mockRestore()
    removeSpy.mockRestore()
    clearIntervalSpy.mockRestore()
  })

  it('DailyRitualsSettingsPanel 移除常驻说明废话并保持单焦点品牌蓝切换', async () => {
    const wrapper = mount(DailyRitualsSettingsPanel)
    await flushPromises()

    expect(wrapper.find('.rituals-subtitle').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('仅在电脑活跃或就位后温和轻提')

    const addBtn = wrapper.get('[data-testid="rituals-add-btn"]')
    expect(addBtn.classes()).toContain('wao-button--primary')

    await addBtn.trigger('click')
    await flushPromises()
    expect(addBtn.classes()).toContain('wao-button--secondary')
    expect(wrapper.get('[data-testid="ritual-save-btn"]').classes()).toContain('wao-button--primary')

    wrapper.unmount()
  })

  it('HomeDateReminderSettings 去冗余副标题、统一 WaoSwitch 并单焦点高亮主保存按钮', async () => {
    const wrapper = mount(HomeDateReminderSettings, {
      global: { stubs: { RouterLink: true } },
    })
    await flushPromises()

    expect(wrapper.text()).not.toContain('提醒短暂出现，随后回到留白')
    expect(wrapper.findAll('.wao-switch').length).toBe(2)
    expect(wrapper.findAll('.home-reminder-btn.is-primary').length).toBe(1)

    await wrapper.get('input[aria-label="首页轻提醒"]').setValue(false)
    await wrapper.get('.home-reminder-btn.is-primary').trigger('click')
    await flushPromises()
    expect(homeDateApi.saveHomeDateSettings).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('已保存')

    wrapper.unmount()
  })

  it('DigitalProfileFacts 去冗余副标题并保留平铺布局与主保存单焦点', async () => {
    const wrapper = mount(DigitalProfileFacts, {
      global: { stubs: { RouterLink: true } },
    })
    await flushPromises()

    expect(wrapper.text()).not.toContain('用于理解小记中的“我”；家人与宠物在数字成员图库独立填写')
    expect(wrapper.find('.primary').exists()).toBe(true)

    await wrapper.get('select').setValue('male')
    await wrapper.get('.primary').trigger('click')
    await flushPromises()
    expect(digitalApi.saveDigitalProfile).toHaveBeenCalledWith('male', 1)
    expect(wrapper.text()).toContain('个人事实已保存')

    wrapper.unmount()
  })
})
